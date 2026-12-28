#include "photo.hpp"
#include "ocr.hpp"

#include <ZXing/ReadBarcode.h>
#include <openssl/evp.h>
#include <turbojpeg.h>
#include <seccomp.h>
#include <sys/resource.h>
#include <unistd.h>
#include <iostream>
#include <optional>
#include <ctime>

static void sandbox() {
    auto rules = seccomp_init(SCMP_ACT_KILL_PROCESS);
    if (!rules) std::exit(1);
    for (int call : {SCMP_SYS(read), SCMP_SYS(readv), SCMP_SYS(write), SCMP_SYS(writev), SCMP_SYS(close),
                     SCMP_SYS(exit), SCMP_SYS(exit_group), SCMP_SYS(brk), SCMP_SYS(mmap),
                     SCMP_SYS(munmap), SCMP_SYS(mremap), SCMP_SYS(mprotect), SCMP_SYS(madvise),
                     SCMP_SYS(futex), SCMP_SYS(clock_gettime), SCMP_SYS(getrandom), SCMP_SYS(rt_sigprocmask),
                     SCMP_SYS(rt_sigaction), SCMP_SYS(rt_sigreturn), SCMP_SYS(getpid), SCMP_SYS(gettid),
                     SCMP_SYS(sched_yield), SCMP_SYS(ioctl), SCMP_SYS(fstat), SCMP_SYS(lseek)}) {
        if (seccomp_rule_add(rules, SCMP_ACT_ALLOW, call, 0)) std::exit(1);
    }
    if (seccomp_load(rules)) std::exit(1);
    seccomp_release(rules);
}

static std::string preview(Image im) {
    auto encoder = tj3Init(TJINIT_COMPRESS);
    Byte* data = nullptr;
    size_t length = 0;
    tj3Set(encoder, TJPARAM_SUBSAMP, TJSAMP_GRAY);
    tj3Set(encoder, TJPARAM_QUALITY, 87);
    if (tj3Compress8(encoder, im.pixels.data(), im.w, 0, im.h, TJPF_GRAY, &data, &length)) std::exit(1);
    tj3Destroy(encoder);
    std::string text(4 * ((length + 2) / 3), '\0');
    EVP_EncodeBlock(reinterpret_cast<Byte*>(text.data()), data, length);
    tj3Free(data);
    return text;
}

static Json codes(Image luminance, const std::vector<Byte>& rgb) {
    using F = ZXing::BarcodeFormat;
    ZXing::ReaderOptions options;
    options.setFormats(F::EAN8 | F::EAN13 | F::UPCA | F::UPCE | F::Code128)
        .setTextMode(ZXing::TextMode::Plain).setMaxNumberOfSymbols(12);
    Json found = Json::array();
    for (int pass = 0; pass < 2; pass++) {
        if (pass) {
            auto local = luminance.blur(30);
            for (size_t i = 0; i < luminance.pixels.size(); i++)
                luminance.pixels[i] = luminance.pixels[i] + 4 > local.pixels[i] ? 255 : 0;
        }
        ZXing::ImageView input(pass ? luminance.pixels.data() : rgb.data(), luminance.w, luminance.h,
                               pass ? ZXing::ImageFormat::Lum : ZXing::ImageFormat::RGB);
        for (const auto& code : ZXing::ReadBarcodes(input, options)) {
            if (!code.isValid()) continue;
            if (code.format() == F::Code128 && !(code.text().size() == 20 && code.text().starts_with("9200"))) continue;
            if (found.size() >= 12) return found;
            std::vector<Point> points;
            for (auto p : code.position()) points.push_back({p.x, p.y});
            found.push_back({{"text", code.text()}, {"format", ZXing::ToString(code.format())}, {"box", bounds(points).box(luminance)}});
        }
        if (std::any_of(found.begin(), found.end(), [](const Json& c) { return c.at("text").get_ref<const std::string&>().size() <= 14; })) break;
    }
    return found;
}

/** One line for each finding, so that the server has them even when the reading is cut short. */
static void tell(const Json& finding) {
    std::cout << finding.dump() << std::endl;
}

static void labels(Network& reader, Network& detector, const Image& gray, size_t count) {
    auto captioned = [](const Reading& line) {
        auto text = line.text;
        for (auto& c : text) c = std::toupper(static_cast<unsigned char>(c));
        return text.starts_with("BEST") || text.starts_with("USE") || text.starts_with("EXP")
            || text.starts_with("LOT") || text.starts_with("BATCH");
    };
    int tries = 0;
    for (auto r : detectText(detector, gray)) {
        if (++tries > 12 || count >= 12 || std::clock() > CLOCKS_PER_SEC * 2.7) break;
        auto line = recognize(reader, r.cut(gray, 0));
        if (!captioned(line) && (line.score < 85 || line.text.size() < 4)) {
            auto other = recognize(reader, r.turned().cut(gray, 0));
            if ((captioned(other) || other.score > line.score || line.text.size() < 4) && other.text.size() >= 4) {
                line = other;
                r = r.turned();
            }
        }
        if (line.text.size() < 4 || line.score < 35) continue;
        if (line.text.find_first_of("0123456789") == std::string::npos) continue;
        tell({{"text", line.text}, {"score", line.score}, {"box", r.box(gray)}, {"crop", preview(r.cut(gray, 4, 440))}});
        count++;
    }
}

static Json stamp(Network& reader, const Image& mask, Frame frame) {
    auto ink = frame.cut(mask, 0, 480);
    auto line = [&](double x0, double y0, double x1, double y1, int pad, int blur) {
        Frame word{ink.w * (x0 + x1) / 2, ink.h * (y0 + y1) / 2, ink.w * (x1-x0), ink.h * (y1-y0), 0};
        auto image = word.cut(ink, pad);
        for (int i = 0; i < image.h; i++) {
            for (int j = 0; j < image.w; j++) {
                if (i < pad || j < pad || i >= image.h-pad || j >= image.w-pad)
                    image.pixels[i*image.w+j] = 0;
            }
        }
        if (blur) image = image.blur(blur);
        for (auto& v : image.pixels) v = 255 - v;
        return recognize(reader, image);
    };
    int end = ink.w * .46, gap = 0, longest = 0;
    for (int x = ink.w * .39; x < ink.w * .5; x++) {
        int black = 0;
        for (int y = 0; y < ink.h / 2; y++) black += ink.at(x, y) > 118;
        gap = black > 1 ? 0 : gap + 1;
        if (gap > longest) {
            longest = gap;
            end = x - gap + 1;
        }
    }
    auto date = line(0, 0, double(end)/ink.w, .52, 5, 1);
    if (date.text.size() < 5 || date.text.find_first_of("0123456789") == std::string::npos) return {};
    auto pack = line(.76, 0, 1, .52, 5, 0);
    auto again = line(0, 0, .47, .49, 3, 0);
    auto lot = line(0, .5, .36, 1, 5, 1);
    auto second = line(0, .5, .37, 1, 3, 0);
    auto crop = frame.cut(mask, 6, 480);
    for (auto& v : crop.pixels) v = 255 - v;
    return {{"text", date.text}, {"score", date.score}, {"pack", pack.text}, {"lot", lot.text},
            {"again",again.text},{"second",second.text},{"secondScore",second.score},
            {"box", frame.box(mask)}, {"crop", preview(crop)}};
}

int main(int argc, char**) {
    constexpr int memory = 256 * 1024 * 1024;
    const rlimit size{memory, memory}, cpu{4, 4}, zero{0, 0};
    if (setrlimit(RLIMIT_AS, &size) || setrlimit(RLIMIT_CPU, &cpu) || setrlimit(RLIMIT_CORE, &zero)) return 1;
    nice(15);
    bool retail = argc > 1;
    Ort::Env env(ORT_LOGGING_LEVEL_FATAL, "reader");
    std::optional<Network> reader, detector;
    if (!retail) {
        reader.emplace(env, "/opt/ocr/rec.onnx", "fetch_name_0");
        detector.emplace(env, "/opt/ocr/det.onnx", "sigmoid_0.tmp_0");
    }
    sandbox();
    constexpr int cap = 3 * 1024 * 1024;
    std::vector<Byte> bytes(cap + 1);
    std::cin.read(reinterpret_cast<char*>(bytes.data()), bytes.size());
    int n = std::cin.gcount();
    auto decoder = tj3Init(TJINIT_DECOMPRESS);
    if (n < 4 || n > cap || tj3DecompressHeader(decoder, bytes.data(), n)) return 1;
    int w = tj3Get(decoder, TJPARAM_JPEGWIDTH), h = tj3Get(decoder, TJPARAM_JPEGHEIGHT);
    if (w < 32 || h < 32 || std::max(w, h) > 2576) return 1;
    std::vector<Byte> rgb(w * h * 3);
    tj3Set(decoder, TJPARAM_SCANLIMIT, 50);
    tj3Set(decoder, TJPARAM_MAXMEMORY, 48);
    if (tj3Decompress8(decoder, bytes.data(), n, rgb.data(), 0, TJPF_RGB)) return 1;
    tj3Destroy(decoder);
    Image gray(w, h);
    for (int i = 0; i < w * h; i++)
        gray.pixels[i] = (rgb[i * 3] + 2 * rgb[i * 3 + 1] + rgb[i * 3 + 2]) / 4;
    tell(codes(gray, rgb));
    if (!retail) {
        size_t count = 0;
        double scale = std::max(1., std::max(w, h) / 1000.);
        Image color(int(w / scale), int(h / scale)), light(color.w, color.h);
        for (int y = 0; y < light.h; y++) {
            for (int x = 0; x < light.w; x++) {
                int i = int(y * scale) * w + int(x * scale);
                color.pixels[y * light.w + x] = std::clamp(128 + rgb[i * 3 + 2] - rgb[i * 3], 0, 255);
                light.pixels[y * light.w + x] = gray.pixels[i];
            }
        }
        color = color.blur(2);
        light = light.blur(2);
        auto background = light.blur(27), base = color.blur(27);
        int tries = 0;
        for (int sign : {1, -1}) {
            Image ink(light.w, light.h);
            int histogram[256]{}, count = 0;
            for (int y = 27; y < ink.h - 27; y++) {
                for (int x = 27; x < ink.w - 27; x++) {
                    int i = ink.w * y + x;
                    int dark = background.pixels[i] - light.pixels[i];
                    int hue = sign * (color.pixels[i] - base.pixels[i]);
                    int value = hue + std::clamp(dark, 0, std::max(0, hue * 2)) / (sign > 0 ? 2 : 4);
                    ink.pixels[i] = std::clamp(value, 0, 255);
                    if (abs(x - ink.w / 2) < ink.w / 3 && abs(y - ink.h / 2) < ink.h / 3) {
                        histogram[ink.pixels[i]]++;
                        count++;
                    }
                }
            }
            int peak = 255;
            for (int n = 0; peak > 14 && n < count / 200; peak--) n += histogram[peak];
            for (auto& b : ink.pixels) b = std::min(255, b * 255 / peak);
            for (auto r : regions(ink, 9)) {
                if (r.w < 200 || r.w / r.h < 2.9 || r.w / r.h > 10) continue;
                if (++tries > 3) break;
                for (auto frame : {r, r.turned()}) {
                    auto item = stamp(*reader, ink, frame);
                    if (item.empty()) continue;
                    tell(item);
                    count++;
                }
            }
        }
        if (std::clock() < CLOCKS_PER_SEC * 2) labels(*reader, *detector, gray, count);
    }
}

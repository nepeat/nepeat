#include "stamp.hpp"

#include <ZXing/ReadBarcode.h>
#include <openssl/evp.h>
#include <turbojpeg.h>
#include <seccomp.h>
#include <sys/resource.h>
#include <unistd.h>
#include <deque>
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

static Json codes(const Image& gray, const std::vector<Byte>& rgb) {
    using F = ZXing::BarcodeFormat;
    ZXing::ReaderOptions options;
    options.setFormats(F::EAN8 | F::EAN13 | F::UPCA | F::UPCE | F::Code128)
        .setTextMode(ZXing::TextMode::Plain).setMaxNumberOfSymbols(12);
    Json found = Json::array();
    std::vector<Frame> known;
    auto isRetail = [](const Json& code) { return code.at("text").get_ref<const std::string&>().size() <= 14; };
    auto scan = [&](const ZXing::ImageView& view, const Frame* place = nullptr) {
        for (const auto& code : ZXing::ReadBarcodes(view, options)) {
            if (!code.isValid() || found.size() >= 12) continue;
            if (code.format() == F::Code128 && !(code.text().size() == 20 && code.text().starts_with("9200"))) continue;
            std::vector<Point> points;
            for (auto p : code.position()) points.push_back({p.x, p.y});
            auto frame = place ? *place : bounds(points);
            known.push_back(frame);
            found.push_back({{"text", code.text()}, {"format", ZXing::ToString(code.format())}, {"box", frame.box(gray)}});
        }
    };
    scan({rgb.data(), gray.w, gray.h, ZXing::ImageFormat::RGB});
    if (std::none_of(found.begin(), found.end(), isRetail)) {
        auto even = gray;
        auto near = gray.blur(30);
        for (size_t i = 0; i < even.pixels.size(); i++) even.pixels[i] = even.pixels[i] + 4 > near.pixels[i] ? 255 : 0;
        scan({even.pixels.data(), even.w, even.h, ZXing::ImageFormat::Lum});
    }
    // A scan line has to cross all bars. On a small sticker that is seen from the side none does, so it is turned upright,
    // and its rows are followed.
    options.setTryRotate(false).setTryInvert(false).setTryDownscale(false);
    int tries = 0;
    for (const auto& place : barcodePlaces(gray)) {
        bool isKnown = std::any_of(known.begin(), known.end(), [&](const Frame& code) {
            return std::hypot(code.x - place.x, code.y - place.y) < std::max(code.w, place.w) / 2;
        });
        if (isKnown) continue;
        if (++tries > 6) break;
        size_t count = found.size();
        for (double slope : {0., .05, -.05, .1, -.1, .15, -.15, .2, -.2}) {
            auto rows = place.band(gray, slope);
            scan({rows.pixels.data(), rows.w, rows.h, ZXing::ImageFormat::Lum}, &place);
            if (found.size() > count) break;
        }
    }
    return found;
}

/** One line for each finding, so that the server has them even when the reading is cut short. */
static void tell(const Json& finding) {
    std::cout << finding.dump() << std::endl;
}

using Dates = std::vector<std::pair<double, DateRead>>;

struct Line {
    Frame frame;
    Steps steps;
    std::string text;
    Dates dates;
    /** Found by its color, as on a can. */
    bool isInk = false;

    double fit() const { return dates.empty() ? NEVER : dates[0].second.fit; }
    double odds() const { return dates.empty() ? NEVER : dates[0].second.odds; }

    /** Where another place is, seen along this line: how far to the right and how far down, in heights of this line. */
    std::pair<double, double> to(double x, double y) const {
        double c = cos(frame.angle), s = sin(frame.angle), dx = x - frame.x, dy = y - frame.y;
        return {(dx * c + dy * s) / frame.h, (dy * c - dx * s) / frame.h};
    }

    bool isAlong(const Line& other) const {
        double turn = std::remainder(frame.angle - other.frame.angle, 2 * M_PI);
        return std::abs(turn) < .2 && other.frame.h < 1.6 * frame.h && frame.h < 1.6 * other.frame.h;
    }
};

/** One cut-out of a line, how wide it is on the photo, and what it says. */
struct Look {
    Steps steps;
    double wide;
    Dates dates;
};

/** What all cut-outs of one line say together about its date. */
struct Stamp {
    const Line* line = nullptr;
    /** The one that shows best what stands around the date. */
    const Look* look = nullptr;
    DateRead date;
    /** How much worse the next best date is. */
    double gap = 0;
    std::string next;
    /** How many cut-outs were asked. */
    int looks = 0;

    std::string before() const { return look ? look->steps.text(0, date.from) : ""; }

    /** For choosing between places. What stands behind "BEST BY" is the date, and small print can look like one. */
    double worth() const {
        auto text = before();
        bool isCaptioned = false;
        for (auto word : {"BY", "BEST", "EXP", "USE", "BEFORE"}) isCaptioned |= text.find(word) != std::string::npos;
        return date.odds + std::min(gap, 5.) + (isCaptioned ? 4 : 0);
    }
};

class PackageText {
    static constexpr double WORTH_A_LOOK = -9, WORTH_SAYING = -6, LIKELY = -10, OTHER_LIKELY = -4, CLEAR_FIT = -3, CLEAR_GAP = 5;
    /** Seconds of processor time after which nothing new is begun, well before the limit that ends the program. */
    static constexpr double LATEST = 4;
    Network& letters;
    const Photos& photos;
    int year;
    /** Stamps point at their lines, so these must not move. */
    std::deque<Line> lines;
    std::vector<Stamp> found;
    /** For lines that run about the same way: how often they made more sense as they were, or turned round. */
    std::map<int, int> votes;
    /** What each line says when it is cut out a little differently, so that it is asked only once. */
    std::map<const Line*, std::vector<Look>> looks;
    /** Letters on cans are narrow. Cut out wider, their dots come apart, and an 8 is no 0. */
    static constexpr Way WIDER[]{{0, 1.15}, {.12, 1.15}, {.24, 1.3}};

    static std::string plain(std::string text) {
        std::erase(text, ' ');
        return text;
    }

    static double spent() {
        return double(std::clock()) / CLOCKS_PER_SEC;
    }

    Dates datesIn(const Steps& steps, bool isFirstLook = false) const {
        auto text = steps.text();
        if (std::count_if(text.begin(), text.end(), [](char c) { return c >= '0' && c <= '9'; }) < 3) return {};
        return DateSearch(steps, year, isFirstLook).run();
    }

    /** Reads a line both ways, or only the way that the others next to it had. Returns true when it may have a date. */
    bool add(const Frame& frame, bool isInk) {
        for (const auto& line : lines) {
            auto [right, down] = line.to(frame.x, frame.y);
            bool isSame = std::abs(right) < .4 && std::abs(down) < .08 && std::abs(sin(frame.angle - line.frame.angle)) < .02
                && std::abs(frame.w / line.frame.w - 1) < .06 && std::abs(frame.h / line.frame.h - 1) < .08;
            if (isSame) return false;
        }
        int& vote = votes[int(std::floor(std::remainder(frame.angle, 2 * M_PI) / (M_PI / 6)))];
        Line ways[2];
        double sure[2]{NEVER, NEVER};
        for (int n : {0, 1}) {
            if (n ? vote > 3 : vote < -3) continue;
            auto way = n ? frame.turned() : frame;
            auto steps = readLine(letters, photos, way);
            sure[n] = steps.confidence();
            ways[n] = {way, std::move(steps), "", {}, isInk};
            ways[n].text = ways[n].steps.text();
            ways[n].dates = datesIn(ways[n].steps, true);
        }
        // "2029" upside down is a clear "EZWZ", so a date says more about the way up than clear letters do.
        double difference = std::max(-9., ways[1].fit()) - std::max(-9., ways[0].fit());
        if (std::abs(difference) < 3) difference = sure[1] - sure[0];
        int best = difference > 0;
        if (sure[1 - best] > NEVER && sure[best] > -.15 && ways[best].text.size() > 4 && std::abs(difference) > .08) vote += best ? -1 : 1;
        if (ways[best].text.size() < 2) return false;
        lines.push_back(std::move(ways[best]));
        return lines.back().fit() > WORTH_A_LOOK;
    }

    const std::vector<Look>& look(const Line* line) {
        auto& all = looks[line];
        if (!all.empty()) return all;
        all.push_back({line->steps, line->frame.w, datesIn(line->steps)});
        for (Way way : WIDER) {
            if (all[0].dates.empty() || spent() > LATEST) break;
            auto steps = readLine(letters, photos, line->frame, way);
            auto dates = datesIn(steps);
            all.push_back({std::move(steps), line->frame.w + line->frame.h * way.grow, std::move(dates)});
        }
        return all;
    }

    /** For a line without a date, the cut-out that says what most of them say, by how sure each is. */
    Look surest(const Line& line) const {
        std::vector<Look> all{{line.steps, line.frame.w, {}}};
        for (Way way : WIDER) {
            if (spent() < LATEST) all.push_back({readLine(letters, photos, line.frame, way), line.frame.w + line.frame.h * way.grow, {}});
        }
        std::map<std::string, double> votes;
        for (const auto& each : all) votes[plain(each.steps.text())] += std::exp(each.steps.odds());
        return *std::max_element(all.begin(), all.end(), [&](const Look& a, const Look& b) {
            return std::pair{votes[plain(a.steps.text())], a.steps.odds()} < std::pair{votes[plain(b.steps.text())], b.steps.odds()};
        });
    }

    Stamp settle(const Line* line) {
        std::vector<const Look*> all;
        for (const auto& each : look(line)) if (!each.dates.empty() && each.dates[0].second.fit > WORTH_A_LOOK - 3) all.push_back(&each);
        if (all.empty()) return {line, nullptr, {}, 0, ""};
        struct Vote { double sum = 0; int count = 0; DateRead read; };
        std::map<std::string, Vote> votes;
        double least = 0, odds = 0;
        for (auto each : all) {
            const auto& [first, surest] = each->dates[0];
            double fit = surest.fit;
            odds += surest.odds / all.size();
            for (const auto& [score, read] : each->dates) {
                auto& vote = votes[plain(read.text)];
                vote.sum += score - first + fit;
                if (!vote.count++) vote.read = read;
            }
            least += fit - 14;
        }
        std::vector<std::pair<double, DateRead>> ranked;
        for (const auto& [key, vote] : votes)
            ranked.push_back({(vote.sum + least / all.size() * (int(all.size()) - vote.count)) / all.size(), vote.read});
        std::sort(ranked.begin(), ranked.end(), [](const auto& a, const auto& b) { return a.first > b.first; });
        Stamp stamp;
        stamp.line = line;
        stamp.gap = 14;
        stamp.looks = all.size();
        for (auto each : all) {
            for (const auto& [score, read] : each->dates) {
                bool isIt = plain(read.text) == plain(ranked[0].second.text);
                if (isIt && (!stamp.look || each->steps.odds() > stamp.look->steps.odds())) stamp.look = each, stamp.date = read;
            }
        }
        stamp.date.fit = ranked[0].first;
        stamp.date.odds = odds;
        if (ranked.size() > 1) stamp.gap = ranked[0].first - ranked[1].first, stamp.next = ranked[1].second.text;
        return stamp;
    }

    /** The places on the photo that have a date, the clearest first. */
    std::vector<Stamp> stamps() {
        std::vector<const Line*> order;
        for (const auto& line : lines) if (line.fit() > WORTH_A_LOOK) order.push_back(&line);
        std::sort(order.begin(), order.end(), [](auto a, auto b) { return a->odds() > b->odds(); });
        std::vector<std::vector<const Line*>> places;
        for (auto line : order) {
            auto known = std::find_if(places.begin(), places.end(), [&](const auto& place) {
                auto [right, down] = place[0]->to(line->frame.x, line->frame.y);
                return place[0]->isAlong(*line) && std::abs(down) < .5 && std::abs(right) < (place[0]->frame.w + line->frame.w) / 2 / place[0]->frame.h;
            });
            // Next to a date that fits well, a bad one is only other print.
            if (known == places.end() && places.size() < 3 && (places.empty() || line->odds() > places[0][0]->odds() - 8)) places.push_back({line});
            else if (known != places.end() && known->size() < 2 && line->odds() > known->front()->odds() - 3) known->push_back(line);
        }
        std::vector<Stamp> all;
        for (const auto& place : places) {
            auto best = settle(place[0]);
            if (place.size() > 1) {
                auto other = settle(place[1]);
                if (other.worth() > best.worth()) std::swap(best, other);
                // The other says something else, and that speaks against this one as much as the other is sure of it.
                if (other.gap > 0 && plain(other.date.text) != plain(best.date.text)) best.gap = std::max(0., best.gap - other.gap), best.next = other.date.text;
            }
            all.push_back(std::move(best));
        }
        std::sort(all.begin(), all.end(), [](const Stamp& a, const Stamp& b) { return a.worth() > b.worth(); });
        // The same date again, somewhere else on the package, is no other date.
        for (size_t i = 1; i < all.size();) {
            bool isKnown = std::any_of(all.begin(), all.begin() + i, [&](const Stamp& other) { return plain(other.date.text) == plain(all[i].date.text); });
            if (isKnown) all.erase(all.begin() + i);
            else i++;
        }
        return all;
    }

    static bool isClear(const Stamp& stamp) {
        // Two digits can be lost: "FEB 10 20" is more likely "FEB 10 2029" than a day in 2020, and "JUN 2029" can be "JUN 11 2029".
        const auto& text = stamp.date.text;
        bool isCut = (text.ends_with("20") && !text.ends_with("2020")) || DateSearch::isMonthOnly(text);
        return stamp.date.fit > CLEAR_FIT && stamp.gap > CLEAR_GAP && stamp.looks > 2 && !isCut;
    }

    bool isDone() {
        found = stamps();
        return !found.empty() && isClear(found[0]);
    }

    /** What stands behind a date on the same line, also when it was found as a piece of its own. */
    std::string after(const Stamp& stamp) const {
        const Line& line = *stamp.line;
        auto text = stamp.look->steps.text(stamp.date.to);
        if (line.isInk || text.find_first_not_of(' ') != std::string::npos) return text;
        double end = line.frame.w / 2 / line.frame.h, nearest = 5;
        for (const auto& other : lines) {
            auto [right, down] = line.to(other.frame.x, other.frame.y);
            double gap = right - other.frame.w / 2 / line.frame.h - end;
            if (!line.isAlong(other) || std::abs(down) > .7 || gap < -1 || gap > nearest || other.steps.confidence() < -.3) continue;
            nearest = gap;
            text = ' ' + other.text;
        }
        return text;
    }

    /** The line under a date, as far as the date goes and on until there is a gap. */
    std::string below(const Stamp& stamp) const {
        const Line& line = *stamp.line;
        const Steps& steps = stamp.look->steps;
        double step = stamp.look->wide / steps.count / line.frame.h, middle = stamp.look->wide / 2 / line.frame.h;
        int begin = 0;
        while (begin < stamp.date.from && steps.best(begin) <= 1) begin++;
        double from = begin * step - middle, to = stamp.date.to * step - middle;
        auto part = [&](const Look& other, double right) {
            double wide = other.wide / line.frame.h, start = right - wide / 2, each = wide / other.steps.count;
            int first = std::max(0, int((from - .5 - start) / each)), last = first, blank = 0;
            for (int t = first; t < other.steps.count; t++) {
                blank = other.steps.best(t) > 1 ? 0 : blank + 1;
                if (start + t * each > to && blank * each > .3) break;
                last = t + 1;
            }
            return other.steps.text(first, last);
        };
        const Line* best = nullptr;
        double sure = -.5;
        for (const auto& other : lines) {
            auto [right, down] = line.to(other.frame.x, other.frame.y);
            double wide = other.frame.w / line.frame.h, start = right - wide / 2;
            if (!line.isAlong(other) || down < .55 || down > 1.5 || start > from + 2 || start + wide < from + 1) continue;
            auto text = part({other.steps, other.frame.w, {}}, right);
            // Half of the line can be a little clearer than the whole.
            double value = other.steps.confidence() + .03 * text.size();
            if (value <= sure || other.steps.confidence() < -.5 || text.size() < 2) continue;
            sure = value;
            best = &other;
        }
        return best ? part(surest(*best), line.to(best->frame.x, best->frame.y).first) : "";
    }

    /** The lines that begin with "LOT", each place once. */
    std::vector<const Line*> lots() const {
        std::vector<const Line*> all, places;
        for (const auto& line : lines) if (line.text.starts_with("LOT") || line.text.starts_with("BATCH")) all.push_back(&line);
        auto value = [](const Line* line) { return line->steps.confidence() + .03 * line->text.size(); };
        std::sort(all.begin(), all.end(), [&](auto a, auto b) { return value(a) > value(b); });
        for (auto line : all) {
            bool isKnown = std::any_of(places.begin(), places.end(), [&](auto place) {
                auto [right, down] = place->to(line->frame.x, line->frame.y);
                return std::abs(down) < .7 && std::abs(right) < (place->frame.w + line->frame.w) / 2 / place->frame.h;
            });
            if (!isKnown && places.size() < 3) places.push_back(line);
        }
        return places;
    }

    /** Bare metal has hardly any color. */
    bool isMetal() const {
        const auto& [photo, smaller] = photos.forStep(8);
        int gray = 0, all = 0;
        for (int y = photo.h / 5; y < photo.h - photo.h / 5; y++) {
            for (int x = photo.w / 5; x < photo.w - photo.w / 5; x++) {
                auto p = photo.at(x, y);
                auto [least, most] = std::minmax({int(p[0]), int(p[1]), int(p[2])});
                gray += (most - least) * 12 < p[0] + p[1] + p[2] + 24;
                all++;
            }
        }
        return gray > all * .7;
    }

    void readInk() {
        auto colors = inks(photos);
        for (auto [level, reach] : {std::pair{.11f, 4}, {.11f, 9}, {.2f, 9}}) {
            bool isNew = false;
            for (const auto& ink : colors) {
                int count = 0;
                for (const auto& group : groups(ink.amount, level, reach)) {
                    if (++count > 3 || spent() > 2.8) break;
                    for (const auto& frame : stampLines(group, ink.scale)) isNew |= add(frame, true);
                }
            }
            // A can that was stamped twice has two dates, so both colors are looked at before one is sure.
            if (isNew && isDone()) return;
        }
    }

    void readPrint(Network& detector, const Image& gray) {
        for (const auto& frame : detectText(detector, gray)) {
            if (spent() > 3.2) break;
            add(frame, false);
        }
        found = stamps();
    }

public:
    PackageText(Network& letters, const Photos& photos, int year) : letters(letters), photos(photos), year(year) {}

    void read(Network& detector, const Image& gray) {
        if (isMetal()) readInk();
        if (found.empty() || !isClear(found[0])) readPrint(detector, gray);
        for (const auto& stamp : found) {
            // The date of another package in the photo is a reason to doubt this one. Other print that is a little like a date is none.
            if (stamp.date.fit < WORTH_SAYING || stamp.date.odds < (&stamp == &found[0] ? LIKELY : OTHER_LIKELY)) continue;
            const auto& line = *stamp.line;
            tell({{"date", stamp.date.text}, {"next", stamp.next}, {"clear", isClear(stamp)}, {"fit", stamp.date.fit}, {"gap", stamp.gap},
                  {"before", stamp.before()}, {"after", after(stamp)}, {"below", line.isInk ? below(stamp) : ""},
                  {"box", line.frame.straight().box(gray)}, {"crop", preview(line.frame.straight().cut(gray, 4, 440))}});
        }
        for (const Line* line : lots()) {
            auto text = surest(*line).steps.text();
            tell({{"text", text.substr(0, 3) == line->text.substr(0, 3) ? text : line->text}, {"box", line->frame.straight().box(gray)}});
        }
    }
};

int main(int argc, char**) {
    constexpr int memory = 512 * 1024 * 1024;
    const rlimit size{memory, memory}, cpu{5, 5}, zero{0, 0};
    if (setrlimit(RLIMIT_AS, &size) || setrlimit(RLIMIT_CPU, &cpu) || setrlimit(RLIMIT_CORE, &zero)) return 1;
    nice(15);
    bool retail = argc > 1;
    Ort::Env env(ORT_LOGGING_LEVEL_FATAL, "reader");
    std::optional<Network> reader, detector;
    if (!retail) {
        reader.emplace(env, "/opt/ocr/stamp.onnx", "y");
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
        PackageText(*reader, Photos({w, h, std::move(rgb)}), 1970 + std::time(nullptr) / 31556952).read(*detector, gray);
    }
}

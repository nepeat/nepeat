#pragma once

#include "photo.hpp"
#include <onnxruntime/onnxruntime_cxx_api.h>
#include <array>

class Network {
    Ort::Session session;
    const char* output;

    static Ort::SessionOptions options() {
        Ort::SessionOptions opts;
        opts.SetIntraOpNumThreads(1).SetInterOpNumThreads(1);
        return opts;
    }

public:
    Network(Ort::Env& env, const char* model, const char* output)
        : session(env, model, options()), output(output) {}

    Ort::Value run(const Image& im, int w, int h) {
        std::vector<float> data(3 * w * h);
        for (int y = 0; y < h; y++) {
            for (int x = 0; x < w; x++) {
                float u = (x + .5f) * im.w / w - .5f, v = (y + .5f) * im.h / h - .5f;
                int i = int(u), j = int(v);
                auto row = [&](int r) {
                    return std::lerp(float(im.at(i, r)), float(im.at(std::min(i + 1, im.w - 1), r)), u - i);
                };
                float f = std::lerp(row(j), row(std::min(j + 1, im.h - 1)), v - j) / 255.f;
                for (int c = 0; c < 3; c++) {
                    constexpr float means[] = {.485, .456, .406}, deviations[] = {.229, .224, .225};
                    data[c * w * h + y * w + x] = (f - means[c]) / deviations[c];
                }
            }
        }
        return run(data, w, h);
    }

    Ort::Value run(std::vector<float>& data, int w, int h) {
        const char* input = "x";
        std::array<int64_t, 4> shape{1, 3, h, w};
        auto info = Ort::MemoryInfo::CreateCpu(OrtDeviceAllocator, OrtMemTypeDefault);
        auto tensor = Ort::Value::CreateTensor<float>(info, data.data(), data.size(), shape.data(), shape.size());
        auto outputs = session.Run(Ort::RunOptions{nullptr}, &input, &tensor, 1, &output, 1);
        return std::move(outputs.front());
    }
};

/** The same line as a curve through the middle of its points, only as high as its letters. */
inline Frame followed(const std::vector<Point>& group, const Frame& r) {
    double c = cos(r.angle), s = sin(r.angle);
    int count = int(r.w) + 2;
    std::vector<double> top(count, 1e9), bottom(count, -1e9);
    for (auto [x, y] : group) {
        double u = (x - r.x) * c + (y - r.y) * s, v = (y - r.y) * c - (x - r.x) * s;
        int i = std::clamp(int(u + count / 2.), 0, count - 1);
        top[i] = std::min(top[i], v), bottom[i] = std::max(bottom[i], v);
    }
    // The least squares of v = a + b u + d u u.
    double n = 0, u1 = 0, u2 = 0, u3 = 0, u4 = 0, v0 = 0, v1 = 0, v2 = 0, tall = 0;
    for (int i = 0; i < count; i++) {
        if (top[i] > bottom[i]) continue;
        double u = i + .5 - count / 2., v = (top[i] + bottom[i]) / 2;
        n++, u1 += u, u2 += u * u, u3 += u * u * u, u4 += u * u * u * u, v0 += v, v1 += v * u, v2 += v * u * u;
        tall += bottom[i] - top[i] + 1;
    }
    double whole = n * (u2 * u4 - u3 * u3) - u1 * (u1 * u4 - u3 * u2) + u2 * (u1 * u3 - u2 * u2);
    if (n < 12 || std::abs(whole) < 1e-6) return r;
    double a = (v0 * (u2 * u4 - u3 * u3) - u1 * (v1 * u4 - u3 * v2) + u2 * (v1 * u3 - u2 * v2)) / whole;
    double b = (n * (v1 * u4 - u3 * v2) - v0 * (u1 * u4 - u3 * u2) + u2 * (u1 * v2 - v1 * u2)) / whole;
    double d = (n * (u2 * v2 - v1 * u3) - u1 * (u1 * v2 - v1 * u2) + v0 * (u1 * u3 - u2 * u2)) / whole;
    if (std::abs(b) > .3 || std::abs(d) * r.w > .4) return r;
    return {r.x - s * a, r.y + c * a, r.w, tall / n, r.angle + std::atan(b), d};
}

/** Lines of which only pieces were found, such as small print that runs up the side of a bag. */
inline std::vector<Frame> joined(const std::vector<Frame>& boxes) {
    constexpr size_t MOST = 16;
    auto isLong = [](const Frame& box) { return box.w > 9 * box.h; };
    std::vector<Frame> lines;
    std::vector<bool> used(boxes.size());
    for (size_t i = 0; i < boxes.size() && lines.size() < MOST; i++) {
        if (used[i] || isLong(boxes[i])) continue;
        const auto& first = boxes[i];
        double c = cos(first.angle), s = sin(first.angle), from = -first.w / 2, to = first.w / 2, tall = first.h, down = 0;
        int count = 1;
        for (bool grew = true; grew;) {
            grew = false;
            for (size_t j = 0; j < boxes.size(); j++) {
                const auto& other = boxes[j];
                double x = (other.x - first.x) * c + (other.y - first.y) * s, y = (other.y - first.y) * c - (other.x - first.x) * s;
                double gap = std::max(from - (x + other.w / 2), x - other.w / 2 - to);
                bool isHere = j == i || used[j] || isLong(other) || std::max(first.h, other.h) > 1.6 * std::min(first.h, other.h) || std::abs(y) > .8 * first.h
                    || std::abs(sin(other.angle - first.angle)) > .12 || gap < -first.h || gap > 5 * first.h;
                if (isHere) continue;
                used[j] = grew = true;
                from = std::min(from, x - other.w / 2), to = std::max(to, x + other.w / 2);
                down += y, count++;
                tall = std::max(tall, other.h);
            }
        }
        if (count < 2) continue;
        used[i] = true;
        double u = (from + to) / 2, v = down / count;
        lines.push_back({first.x + u * c - v * s, first.y + u * s + v * c, to - from, tall * 1.15, first.angle});
    }
    return lines;
}

inline std::vector<Frame> detectText(Network& detector, const Image& im) {
    // How sure the detector has to be of a point, as it was published.
    constexpr float LEAST = .20f;
    // A square photo gets no more pixels than another one, for the memory that this takes.
    double scale = std::min(1280. / std::max(im.w, im.h), std::sqrt(1280. * 960 / (double(im.w) * im.h)));
    int w = std::max(32, int(round(im.w * scale / 32)) * 32), h = std::max(32, int(round(im.h * scale / 32)) * 32);
    auto result = detector.run(im, w, h);
    auto p = result.GetTensorData<float>();
    std::vector<Frame> boxes;
    std::vector<bool> seen(w * h);
    for (int i = 0; i < w * h; i++) {
        if (seen[i] || p[i] < LEAST) continue;
        std::vector<Point> group{{i % w, i / w}};
        seen[i] = true;
        for (size_t j = 0; j < group.size(); j++) {
            auto [x, y] = group[j];
            for (int v = std::max(0, y - 1); v <= std::min(h - 1, y + 1); v++) {
                for (int u = std::max(0, x - 1); u <= std::min(w - 1, x + 1); u++) {
                    int pos = v * w + u;
                    if (seen[pos] || p[pos] < LEAST) continue;
                    seen[pos] = true;
                    group.push_back({u, v});
                }
            }
        }
        if (group.size() < 36) continue;
        auto r = bounds(group);
        if (r.w < 18 || r.h < 3 || r.w < r.h * 1.5 || r.w > r.h * 38) continue;
        if (r.w > 5 * r.h || r.h > 12) r = followed(group, r);
        double pad = 1.45 * r.w * r.h / (r.w + r.h);
        boxes.push_back({r.x * im.w / w, r.y * im.h / h, (r.w + pad) / scale, (r.h + pad) / scale, r.angle, r.bend * scale});
    }
    std::sort(boxes.begin(), boxes.end(), [](Frame a, Frame b) { return a.w * a.h > b.w * b.h; });
    auto whole = joined(boxes);
    boxes.insert(boxes.end(), whole.begin(), whole.end());
    return boxes;
}

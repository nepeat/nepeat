#pragma once

#include "photo.hpp"
#include <onnxruntime/onnxruntime_cxx_api.h>
#include <array>

class Network {
    Ort::Session session;
    const char* output;

    static Ort::SessionOptions options() {
        Ort::SessionOptions opts;
        opts.SetIntraOpNumThreads(1).SetInterOpNumThreads(1).DisableCpuMemArena().DisableMemPattern();
        return opts;
    }

public:
    Network(Ort::Env& env, const char* model, const char* output)
        : session(env, model, options()), output(output) {}

    Ort::Value run(const Image& im, int w, int h, bool detect = false) {
        const char* input = "x";
        std::array<int64_t, 4> shape{1, 3, h, w};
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
                    data[c * w * h + y * w + x] = detect ? (f - means[c]) / deviations[c] : f * 2 - 1;
                }
            }
        }
        auto info = Ort::MemoryInfo::CreateCpu(OrtDeviceAllocator, OrtMemTypeDefault);
        auto tensor = Ort::Value::CreateTensor<float>(info, data.data(), data.size(), shape.data(), shape.size());
        auto outputs = session.Run(Ort::RunOptions{nullptr}, &input, &tensor, 1, &output, 1);
        return std::move(outputs.front());
    }
};

struct Reading {
    std::string text;
    int score = 100;
};

inline Reading recognize(Network& reader, const Image& im) {
    auto result = reader.run(im, std::clamp(48 * im.w / im.h, 48, 768), 48);
    auto probabilities = result.GetTensorData<float>();
    auto shape = result.GetTensorTypeAndShapeInfo().GetShape();
    constexpr std::string_view chars = " 0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!\"#$%&'()*+,-./:;<=>?@[\\]_`{|}^~";
    Reading line;
    int previous = -1;
    for (int t = 0; t < shape[1]; t++) {
        auto step = probabilities + t * shape[2];
        int k = std::max_element(step, step + shape[2]) - step;
        if (k && k != previous) {
            line.text += k == shape[2] - 1 ? ' ' : k < int(chars.size()) ? chars[k] : '?';
            line.score = std::min(line.score, int(step[k] * 100));
        }
        previous = k;
    }
    return line;
}

inline std::vector<Frame> detectText(Network& detector, const Image& im) {
    double scale = 768. / std::max(im.w, im.h);
    int w = std::max(32, int(round(im.w * scale / 32)) * 32), h = std::max(32, int(round(im.h * scale / 32)) * 32);
    auto result = detector.run(im, w, h, true);
    auto p = result.GetTensorData<float>();
    std::vector<Frame> boxes;
    std::vector<bool> seen(w * h);
    for (int i = 0; i < w * h; i++) {
        if (seen[i] || p[i] < .30f) continue;
        std::vector<Point> group{{i % w, i / w}};
        seen[i] = true;
        for (size_t j = 0; j < group.size(); j++) {
            auto [x, y] = group[j];
            for (int v = std::max(0, y - 1); v <= std::min(h - 1, y + 1); v++) {
                for (int u = std::max(0, x - 1); u <= std::min(w - 1, x + 1); u++) {
                    int pos = v * w + u;
                    if (seen[pos] || p[pos] < .30f) continue;
                    seen[pos] = true;
                    group.push_back({u, v});
                }
            }
        }
        if (group.size() < 36) continue;
        auto r = bounds(group);
        if (r.w < 18 || r.h < 3 || r.w < r.h * 1.5 || r.w > r.h * 38) continue;
        double pad = 1.45 * r.w * r.h / (r.w + r.h);
        boxes.push_back({r.x * im.w / w, r.y * im.h / h, (r.w + pad) / scale, (r.h + pad) / scale, r.angle});
    }
    std::sort(boxes.begin(), boxes.end(), [](Frame a, Frame b) { return a.w * a.h > b.w * b.h; });
    return boxes;
}

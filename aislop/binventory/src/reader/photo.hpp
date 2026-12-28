#pragma once

#include <algorithm>
#include <cmath>
#include <vector>
#include <nlohmann/json.hpp>

using Json = nlohmann::json;
using Byte = unsigned char;

struct Image {
    int w, h;
    std::vector<Byte> pixels;

    Image(int width, int height) : w(width), h(height), pixels(w * h) {}

    Byte at(int x, int y) const {
        return x < 0 || y < 0 || x >= w || y >= h ? 0 : pixels[y * w + x];
    }

    Image blur(int radius) const {
        Image tmp(w, h), out(w, h);
        for (int y = 0; y < h; y++) {
            int sum = 0;
            for (int x = -radius; x < w; x++) {
                sum += at(x + radius, y) - at(x - radius - 1, y);
                if (x >= 0) tmp.pixels[y * w + x] = sum / (2 * radius + 1);
            }
        }
        for (int x = 0; x < w; x++) {
            int sum = 0;
            for (int y = -radius; y < h; y++) {
                sum += tmp.at(x, y + radius) - tmp.at(x, y - radius - 1);
                if (y >= 0) out.pixels[y * w + x] = sum / (2 * radius + 1);
            }
        }
        return out;
    }
};

struct Frame {
    double x, y, w, h, angle;

    Frame turned() const {
        return {x, y, w, h, angle + M_PI};
    }

    Json box(const Image& im) const {
        double c = std::abs(cos(angle)), s = std::abs(sin(angle));
        double dx = (w * c + h * s) / 2, dy = (w * s + h * c) / 2;
        double left = std::max(0., x - dx), top = std::max(0., y - dy);
        return {{"x", left / im.w}, {"y", top / im.h},
                {"width", (std::min(double(im.w), x + dx) - left) / im.w},
                {"height", (std::min(double(im.h), y + dy) - top) / im.h}};
    }

    Image cut(const Image& im, int pad, int maxWidth = 1000) const {
        double c = cos(angle), s = sin(angle), scale = std::max(1., w / maxWidth);
        Image out(int(w / scale) + 2 * pad, int(h / scale) + 2 * pad);
        for (int j = 0; j < out.h; j++) {
            for (int i = 0; i < out.w; i++) {
                double u = (i - out.w / 2) * scale, v = (j - out.h / 2) * scale;
                out.pixels[j * out.w + i] = im.at(int(x + c * u - s * v), int(y + s * u + c * v));
            }
        }
        return out;
    }
};

struct Point { int x, y; };

inline Frame bounds(const std::vector<Point>& points) {
    Frame best{0, 0, 1e5, 1e5, 0};
    for (int degree = -90; degree < 0; degree++) {
        double angle = degree * M_PI / 180, c = cos(angle), s = sin(angle);
        double x0 = 1e5, y0 = 1e5, x1 = -1e5, y1 = -1e5;
        for (auto [x, y] : points) {
            double u = x * c + y * s, v = y * c - x * s;
            x0 = std::min(x0, u);
            x1 = std::max(x1, u);
            y0 = std::min(y0, v);
            y1 = std::max(y1, v);
        }
        double w = x1 - x0 + 1, h = y1 - y0 + 1;
        if (w * h < best.w * best.h) {
            best = {((x0 + x1) * c - (y0 + y1) * s) / 2, ((x0 + x1) * s + (y0 + y1) * c) / 2,
                    std::max(w, h), std::min(w, h), angle + (h > w ? M_PI / 2 : 0)};
        }
    }
    return best;
}

inline std::vector<Frame> regions(const Image& ink, int gap) {
    constexpr int step = 6;
    Image binary = ink;
    for (auto& b : binary.pixels) b = b > 119 ? 255 : 0;
    auto density = binary.blur(6);
    int cols = ink.w / step, rows = ink.h / step;
    std::vector<bool> active(cols * rows);
    for (int i = 0; i < cols * rows; i++) {
        active[i] = density.at(i % cols * step, i / cols * step) >= 40;
    }
    std::vector<Frame> result;
    for (int i = 0; i < cols * rows; i++) {
        if (!active[i]) continue;
        std::vector<Point> group{{i % cols * step, i / cols * step}};
        active[i] = false;
        for (size_t k = 0; k < group.size(); k++) {
            auto [x, y] = group[k];
            for (int j = std::max(0, y / step - gap); j <= std::min(rows - 1, y / step + gap); j++) {
                for (int a = std::max(0, x / step - gap); a <= std::min(cols - 1, x / step + gap); a++) {
                    if (!active[j * cols + a]) continue;
                    active[j * cols + a] = false;
                    group.push_back({a * step, j * step});
                }
            }
        }
        if (group.size() < 28) continue;
        auto r = bounds(group);
        if (r.w >= 72 && r.h >= 10 && r.w > 1.7 * r.h && group.size() * step * step > r.w * r.h * .16)
            result.push_back(r);
    }
    std::sort(result.begin(), result.end(), [](Frame a, Frame b) { return a.w * a.h > b.w * b.h; });
    return result;
}

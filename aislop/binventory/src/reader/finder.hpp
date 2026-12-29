#pragma once

#include "ocr.hpp"
#include "stamp.hpp"

struct Place {
    double sure;
    Frame frame;
};

/**
 * Where the network of dev/stamps/finder.py sees dates on a photo, the surest first. It looks at the whole photo made
 * smaller, so it also sees a date that is too small to be among the largest lines. It does not read: a line that it
 * gives still has to say a date.
 */
inline std::vector<Place> findDates(Network& finder, const Photos& photos) {
    constexpr int CELL = 4;
    constexpr double LEAST = .1, REACH = 32;
    constexpr size_t MOST = 6;
    const auto& full = photos.full();
    double scale = std::min(1280. / std::max(full.w, full.h), std::sqrt(1280. * 960 / (double(full.w) * full.h)));
    int w = std::max(32, int(round(full.w * scale / 32)) * 32), h = std::max(32, int(round(full.h * scale / 32)) * 32);
    double across = double(full.w) / w, down = double(full.h) / h;
    const auto& [photo, smaller] = photos.forStep(std::min(across, down));
    std::vector<float> data(3 * w * h);
    for (int y = 0; y < h; y++) {
        for (int x = 0; x < w; x++) {
            double u = (x + .5) * across / smaller - .5, v = (y + .5) * down / smaller - .5;
            int left = floor(u), up = floor(v);
            float fx = u - left, fy = v - up;
            auto p = photo.at(left, up), q = photo.at(left + 1, up), r = photo.at(left, up + 1), t = photo.at(left + 1, up + 1);
            for (int k = 0; k < 3; k++)
                data[(k * h + y) * w + x] = std::lerp(std::lerp(float(p[k]), float(q[k]), fx), std::lerp(float(r[k]), float(t[k]), fx), fy) / 255 - .5f;
        }
    }
    auto output = finder.run(data, w, h);
    auto values = output.GetTensorData<float>();
    int cols = w / CELL, rows = h / CELL;
    auto at = [&](int k, int x, int y) { return double(values[(k * rows + y) * cols + x]); };
    std::vector<Place> all, best;
    for (int y = 0; y < rows; y++) {
        for (int x = 0; x < cols; x++) {
            double sure = 1 / (1 + std::exp(-at(0, x, y)));
            if (sure < LEAST) continue;
            bool isTop = true;
            for (int v = std::max(0, y - 1); v <= std::min(rows - 1, y + 1); v++) {
                for (int u = std::max(0, x - 1); u <= std::min(cols - 1, x + 1); u++) isTop &= at(0, u, v) <= at(0, x, y);
            }
            if (!isTop) continue;
            double wide = std::exp(std::min(8., at(3, x, y))), tall = std::exp(std::min(8., at(4, x, y)));
            all.push_back({sure, {(x * CELL + CELL / 2 + at(1, x, y) * REACH) * across, (y * CELL + CELL / 2 + at(2, x, y) * REACH) * down,
                                  wide * across, tall * across, std::atan2(at(6, x, y), at(5, x, y)) / 2}});
        }
    }
    std::sort(all.begin(), all.end(), [](const Place& a, const Place& b) { return a.sure > b.sure; });
    for (const auto& place : all) {
        bool isKnown = std::any_of(best.begin(), best.end(), [&](const Place& other) {
            return std::hypot(place.frame.x - other.frame.x, place.frame.y - other.frame.y) < .6 * std::max(place.frame.h, other.frame.h);
        });
        if (!isKnown) best.push_back(place);
        if (best.size() == MOST) break;
    }
    return best;
}

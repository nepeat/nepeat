#pragma once

#include "ocr.hpp"
#include "stamp.hpp"

/** What a date is for, as far as the print around it tells: how likely it is that the package is good until then, or was made then. */
struct Purpose {
    double good = 0, made = 0;
};

/**
 * Asks the network of dev/stamps/purpose.py. It looks at the date with the lines above and below it, and knows captions in
 * letters that the readers do not know. The frame is as high as the digits, and "zoom" shows more or less around it.
 */
inline Purpose purposeOf(Network& network, const Photos& photos, const Frame& date, double zoom) {
    constexpr int WIDE = 640, HIGH = 128, TALL = 24, MIDDLE = 380;
    double step = date.h / TALL / zoom, c = cos(date.angle), s = sin(date.angle);
    const auto& [photo, smaller] = photos.forStep(step);
    int n = std::max(1, int(round(step / smaller)));
    std::vector<float> data(3 * WIDE * HIGH);
    for (int j = 0; j < HIGH; j++) {
        for (int i = 0; i < WIDE; i++) {
            float total[3]{};
            for (int k = 0; k < n * n; k++) {
                double u = (i + (k % n + .5) / n - MIDDLE) * step, v = (j + (k / n + .5) / n - HIGH / 2.) * step;
                double x = (date.x + c * u - s * v) / smaller - .5, y = (date.y + s * u + c * v) / smaller - .5;
                int left = floor(x), up = floor(y);
                float fx = x - left, fy = y - up;
                auto p = photo.at(left, up), q = photo.at(left + 1, up), r = photo.at(left, up + 1), t = photo.at(left + 1, up + 1);
                for (int m = 0; m < 3; m++) total[m] += std::lerp(std::lerp(float(p[m]), float(q[m]), fx), std::lerp(float(r[m]), float(t[m]), fx), fy);
            }
            for (int m = 0; m < 3; m++) data[(m * HIGH + j) * WIDE + i] = total[m] / (255 * n * n) - .5f;
        }
    }
    auto output = network.run(data, WIDE, HIGH);
    auto values = output.GetTensorData<float>();
    double good = std::exp(values[0]), made = std::exp(values[1]), sum = good + made + std::exp(values[2]);
    return {good / sum, made / sum};
}

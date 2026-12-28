#pragma once

#include "dates.hpp"
#include "ocr.hpp"
#include "photo.hpp"

#include <limits>
#include <numeric>

struct Photo {
    int w, h;
    std::vector<Byte> rgb;

    const Byte* at(int x, int y) const {
        return rgb.data() + 3 * (std::clamp(y, 0, h - 1) * w + std::clamp(x, 0, w - 1));
    }

    Photo half() const {
        Photo small{w / 2, h / 2, std::vector<Byte>(w / 2 * (h / 2) * 3)};
        for (int y = 0; y < small.h; y++) {
            for (int x = 0; x < small.w; x++) {
                auto a = rgb.data() + 3 * (2 * y * w + 2 * x), b = a + 3 * w;
                for (int k = 0; k < 3; k++) small.rgb[3 * (y * small.w + x) + k] = (a[k] + a[k + 3] + b[k] + b[k + 3] + 2) / 4;
            }
        }
        return small;
    }
};

/** The photo in its own size and made smaller by halves, so that a large stamp is as quick to cut out as a small one. */
class Photos {
    std::vector<Photo> sizes;

public:
    explicit Photos(Photo photo) {
        sizes.push_back(std::move(photo));
        while (sizes.size() < 4 && std::min(sizes.back().w, sizes.back().h) >= 64) sizes.push_back(sizes.back().half());
    }

    /** The smallest one that still has a pixel for each step, and how much smaller it is. */
    std::pair<const Photo&, double> forStep(double step) const {
        size_t n = 0;
        while (n + 1 < sizes.size() && step >= (2 << n)) n++;
        return {sizes[n], double(1 << n)};
    }

    const Photo& full() const { return sizes[0]; }
};

/** A small picture of numbers. */
struct Map {
    int w, h;
    std::vector<float> values;

    Map(int width, int height) : w(width), h(height), values(w * h) {}

    /** The mean of a square, or of the part of it that is on the map. */
    Map blur(int radius) const {
        Map tmp(w, h), out(w, h);
        auto pass = [radius](const std::vector<float>& from, std::vector<float>& to, int count, int step, int start) {
            double sum = 0;
            int left = 0, right = -1;
            for (int i = 0; i < count; i++) {
                while (right < std::min(count - 1, i + radius)) sum += from[start + ++right * step];
                while (left < i - radius) sum -= from[start + left++ * step];
                to[start + i * step] = sum / (right - left + 1);
            }
        };
        for (int y = 0; y < h; y++) pass(values, tmp.values, w, 1, y * w);
        for (int x = 0; x < w; x++) pass(tmp.values, out.values, h, w, x);
        return out;
    }
};

struct Spot { float x, y; };

/** The ink of one color on a photo made smaller: how much stronger its color is than around it, for the light there is. */
struct Ink {
    Map amount;
    double scale;
};

/**
 * Metal has no color and the ink on it has one. So blue or red against the surroundings shows the stamp, and hides
 * scratches, rings and glare. Two stamps on top of each other come apart.
 */
inline std::array<Ink, 2> inks(const Photos& photos) {
    constexpr int SIDE = 1000, AROUND = 27;
    double whole = std::max(1., std::max(photos.full().w, photos.full().h) / double(SIDE));
    const auto& [photo, smaller] = photos.forStep(whole);
    double scale = whole / smaller;
    Map light(photo.w / scale, photo.h / scale), color(light.w, light.h);
    int step = std::max(1, int(round(scale)));
    for (int y = 0; y < light.h; y++) {
        for (int x = 0; x < light.w; x++) {
            int r = 0, g = 0, b = 0;
            for (int j = 0; j < step; j++) {
                for (int i = 0; i < step; i++) {
                    auto p = photo.at(x * scale + i, y * scale + j);
                    r += p[0], g += p[1], b += p[2];
                }
            }
            light.values[y * light.w + x] = (r + 2 * g + b) / (4. * step * step);
            color.values[y * light.w + x] = double(b - r) / (step * step);
        }
    }
    light = light.blur(1);
    color = color.blur(1);
    auto surface = light.blur(AROUND), usual = color.blur(AROUND);
    std::array<Ink, 2> result{Ink{Map(light.w, light.h), whole}, Ink{Map(light.w, light.h), whole}};
    for (int n = 0; n < 2; n++) {
        auto& ink = result[n].amount.values;
        for (size_t i = 0; i < ink.size(); i++) {
            float base = std::max(12.f, surface.values[i]);
            float hue = std::max(0.f, (n ? -1 : 1) * (color.values[i] - usual.values[i]) / base);
            float dark = std::clamp((surface.values[i] - light.values[i]) / base, 0.f, 2 * hue);
            ink[i] = hue + dark / 2;
        }
    }
    return result;
}

/** Ink that is close together: the points of each group. First come those with most edges, as letters have and a rim has not. */
inline std::vector<std::vector<Spot>> groups(const Map& ink, float level, int REACH) {
    constexpr int CELL = 5;
    Map on(ink.w, ink.h);
    for (size_t i = 0; i < ink.values.size(); i++) on.values[i] = ink.values[i] > level;
    auto dense = on.blur(6);
    int cols = ink.w / CELL, rows = ink.h / CELL;
    std::vector<int> group(cols * rows, -1);
    auto active = [&](int i) { return dense.values[(i / cols * CELL + CELL / 2) * ink.w + i % cols * CELL + CELL / 2] >= .16; };
    std::vector<std::vector<Spot>> result;
    std::vector<int> edges;
    for (int i = 0; i < cols * rows; i++) {
        if (group[i] >= 0 || !active(i)) continue;
        std::vector<int> cells{i};
        group[i] = result.size();
        for (size_t k = 0; k < cells.size(); k++) {
            int x = cells[k] % cols, y = cells[k] / cols;
            for (int v = std::max(0, y - REACH); v <= std::min(rows - 1, y + REACH); v++) {
                for (int u = std::max(0, x - REACH); u <= std::min(cols - 1, x + REACH); u++) {
                    int j = v * cols + u;
                    if (group[j] >= 0 || !active(j)) continue;
                    group[j] = result.size();
                    cells.push_back(j);
                }
            }
        }
        std::vector<Spot> spots;
        edges.push_back(0);
        for (int cell : cells) {
            for (int y = cell / cols * CELL; y < (cell / cols + 1) * CELL; y++) {
                for (int x = cell % cols * CELL; x < (cell % cols + 1) * CELL; x++) {
                    bool here = on.values[y * ink.w + x];
                    if (here) spots.push_back({float(x), float(y)});
                    edges.back() += here != (x && on.values[y * ink.w + x - 1]);
                }
            }
        }
        result.push_back(std::move(spots));
    }
    std::vector<int> order(result.size());
    std::iota(order.begin(), order.end(), 0);
    std::sort(order.begin(), order.end(), [&](int a, int b) { return edges[a] > edges[b]; });
    std::vector<std::vector<Spot>> sorted;
    for (int i : order) if (result[i].size() >= 100) sorted.push_back(std::move(result[i]));
    return sorted;
}

/**
 * The lines of a stamp. Seen along the lines, ink falls into sharp rows with nothing between them, so the direction is
 * the one with the sharpest rows. The whole height is a line as well, for a stamp that has only one.
 */
inline std::vector<Frame> linesOf(const std::vector<Spot>& spots, double scale) {
    double best = -1, angle = 0, low = 0;
    std::vector<double> profile;
    auto look = [&](double from, double to, double step, size_t skip) {
        best = -1;
        for (double a = from; a <= to; a += step) {
            double c = cos(a), s = sin(a), least = 1e9, most = -1e9;
            for (size_t i = 0; i < spots.size(); i += skip) {
                double v = spots[i].y * c - spots[i].x * s;
                least = std::min(least, v), most = std::max(most, v);
            }
            std::vector<double> rows(int(most - least) + 3), soft(rows.size());
            for (size_t i = 0; i < spots.size(); i += skip) rows[int(spots[i].y * c - spots[i].x * s - least) + 1]++;
            double sharp = 0;
            for (size_t i = 1; i + 1 < rows.size(); i++) {
                soft[i] = (rows[i - 1] + rows[i] + rows[i + 1]) / 3;
                sharp += soft[i] * soft[i];
            }
            if (sharp > best) best = sharp, angle = a, low = least - 1, profile = soft;
        }
    };
    constexpr double DEGREE = M_PI / 180;
    look(-90 * DEGREE, 89 * DEGREE, 3 * DEGREE, 1 + spots.size() / 3000);
    double rough = angle;
    look(rough - 3 * DEGREE, rough + 3 * DEGREE, .5 * DEGREE, 1);
    double peak = *std::max_element(profile.begin(), profile.end()) * .06;
    int first = 0, last = profile.size() - 1;
    while (first < last && profile[first] <= peak) first++;
    while (last > first && profile[last] <= peak) last--;
    double tall = last - first + 1;
    std::vector<std::pair<double, double>> spans{{low + first, low + last + 1}};
    if (tall > 16) {
        int gap = first + tall * .3;
        for (int i = gap; i < first + tall * .7; i++) if (profile[i] < profile[gap]) gap = i;
        // Each line only as far as it has ink, and not the empty rows between the two.
        int above = gap, under = gap;
        while (above > first && profile[above] <= peak) above--;
        while (under < last && profile[under] <= peak) under++;
        spans.push_back({low + first, low + above + 1});
        spans.push_back({low + under, low + last + 1});
    }
    std::vector<Frame> result;
    double c = cos(angle), s = sin(angle);
    for (auto [top, bottom] : spans) {
        std::vector<double> along;
        for (auto [x, y] : spots) {
            double v = y * c - x * s;
            if (v >= top && v < bottom) along.push_back(x * c + y * s);
        }
        if (along.size() < 40) continue;
        std::sort(along.begin(), along.end());
        double left = along[along.size() / 200], right = along[along.size() - 1 - along.size() / 200], h = bottom - top;
        if (right - left < 60 || right - left < 1.5 * h) continue;
        double u = (left + right) / 2, v = (top + bottom) / 2;
        result.push_back({(u * c - v * s) * scale, (u * s + v * c) * scale, (right - left + 1.6 * h) * scale, h * 1.25 * scale, angle});
    }
    return result;
}

/** The lines of a stamp, and those of each half: on a round can the two ends seldom lie on one straight line. */
inline std::vector<Frame> stampLines(const std::vector<Spot>& spots, double scale) {
    auto lines = linesOf(spots, scale);
    if (lines.empty() || lines[0].w < 4 * lines[0].h) return lines;
    double c = cos(lines[0].angle), s = sin(lines[0].angle), middle = (lines[0].x * c + lines[0].y * s) / scale;
    std::vector<Spot> halves[2];
    for (auto spot : spots) halves[spot.x * c + spot.y * s > middle].push_back(spot);
    for (const auto& half : halves) {
        for (const auto& line : linesOf(half, scale)) lines.push_back(line);
    }
    return lines;
}

/** What a line is cut out to: this high, and at most this wide. */
constexpr int LINE = 32, WIDEST = 960;

struct Way { double grow = 0, shift = 0, stretch = 1; };

/** Cuts a line out upright, in color and with even contrast, as normal() in dev/stamps/train.py does. */
inline std::pair<std::vector<float>, int> cutLine(const Photos& photos, const Frame& frame, Way way = {}) {
    double w = frame.w + frame.h * way.grow, h = frame.h * (1 + way.grow);
    int wide = std::clamp(int(round(w * LINE / h * way.stretch)), 16, WIDEST);
    double c = cos(frame.angle), s = sin(frame.angle), dx = w / wide, dy = h / LINE;
    double x0 = frame.x - s * way.shift * frame.h, y0 = frame.y + c * way.shift * frame.h;
    const auto& [photo, smaller] = photos.forStep(std::min(dx, dy));
    int nx = std::max(1, int(round(dx / smaller))), ny = std::max(1, int(round(dy / smaller)));
    std::vector<float> data(3 * wide * LINE);
    double sum = 0, squares = 0;
    for (int j = 0; j < LINE; j++) {
        for (int i = 0; i < wide; i++) {
            float total[3]{};
            for (int b = 0; b < ny; b++) {
                for (int a = 0; a < nx; a++) {
                    double u = (i + (a + .5) / nx - wide / 2.) * dx, v = (j + (b + .5) / ny - LINE / 2.) * dy + frame.bend * u * u;
                    double x = (x0 + c * u - s * v) / smaller - .5, y = (y0 + s * u + c * v) / smaller - .5;
                    int left = floor(x), up = floor(y);
                    float fx = x - left, fy = y - up;
                    auto p = photo.at(left, up), q = photo.at(left + 1, up), r = photo.at(left, up + 1), t = photo.at(left + 1, up + 1);
                    for (int k = 0; k < 3; k++) total[k] += std::lerp(std::lerp(float(p[k]), float(q[k]), fx), std::lerp(float(r[k]), float(t[k]), fx), fy);
                }
            }
            double gray = 0;
            for (int k = 0; k < 3; k++) {
                float value = total[k] / (255 * nx * ny);
                data[(k * LINE + j) * wide + i] = value;
                gray += value / 3;
            }
            sum += gray;
            squares += gray * gray;
        }
    }
    double mean = sum / (wide * LINE), spread = std::max(.04, std::sqrt(std::max(0., squares / (wide * LINE) - mean * mean)));
    for (auto& v : data) v = std::clamp((v - mean) / spread, -5., 5.);
    return {std::move(data), wide};
}

/** Reads one line with the network that knows dotted letters. */
inline Steps readLine(Network& network, const Photos& photos, const Frame& frame, Way way = {}) {
    auto [data, wide] = cutLine(photos, frame, way);
    auto output = network.run(data, wide, LINE);
    auto values = output.GetTensorData<float>();
    int count = output.GetTensorTypeAndShapeInfo().GetShape()[1];
    return {count, std::vector<float>(values, values + count * CLASSES)};
}

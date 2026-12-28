#pragma once

#include <algorithm>
#include <cmath>
#include <numeric>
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
    /** A line on a soft bag is curved: this times the square of the way from its middle is how far down it is there. */
    double bend = 0;

    Frame turned() const {
        return {x, y, w, h, angle + M_PI, -bend};
    }

    /** With room for the bend, for showing it to a person. */
    Frame straight() const {
        double drop = bend * w * w / 4;
        return {x - sin(angle) * drop / 2, y + cos(angle) * drop / 2, w, h + std::abs(drop), angle};
    }

    Json box(const Image& im) const {
        double c = std::abs(cos(angle)), s = std::abs(sin(angle));
        double dx = (w * c + h * s) / 2, dy = (w * s + h * c) / 2;
        double left = std::max(0., x - dx), top = std::max(0., y - dy);
        return {{"x", left / im.w}, {"y", top / im.h},
                {"width", (std::min(double(im.w), x + dx) - left) / im.w},
                {"height", (std::min(double(im.h), y + dy) - top) / im.h}};
    }

    /**
     * Some rows through a barcode, twice as wide as it is. They can run down to the right by a slope, and each is the mean
     * of five. The light is evened out along each row, because a dark bag beside a sticker hides its bars. What has no
     * bars counts as light, because a scan needs an empty place before the first one.
     */
    Image band(const Image& im, double slope) const {
        constexpr int ROWS = 36, NEAR = 36;
        Image out(int(w * 2), ROWS);
        std::vector<double> line(out.w), row(out.w + 1);
        double c = cos(angle), s = sin(angle);
        auto soft = [&](double px, double py) {
            int left = floor(px), up = floor(py);
            double a = px - left, b = py - up;
            return std::lerp(std::lerp(double(im.at(left, up)), double(im.at(left + 1, up)), a),
                             std::lerp(double(im.at(left, up + 1)), double(im.at(left + 1, up + 1)), a), b);
        };
        for (int j = 0; j < ROWS; j++) {
            for (int i = 0; i < out.w; i++) {
                double u = i / 2. - w / 2, v = ((j + .5) / ROWS - .5) * h * .9 + slope * u, sum = 0;
                for (int k = -2; k <= 2; k++) sum += soft(x + c * u - s * (v + k), y + s * u + c * (v + k));
                row[i + 1] = row[i] + sum / 5;
                line[i] = sum / 5;
            }
            for (int i = 0; i < out.w; i++) {
                int left = std::max(0, i - NEAR), right = std::min(out.w, i + NEAR + 1);
                out.pixels[j * out.w + i] = std::clamp(180 + 3 * (line[i] - (row[right] - row[left]) / (right - left)), 0., 255.);
            }
        }
        return out;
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

/** Places where all edges run the same way, as the bars of a barcode do, each with the direction across its bars. */
inline std::vector<Frame> barcodePlaces(const Image& gray) {
    constexpr int CELL = 24, STEP = 2;
    int cols = gray.w / CELL, rows = gray.h / CELL;
    struct Cell { double along = 0, across = 0, both = 0; bool isBars = false; };
    std::vector<Cell> cells(cols * rows);
    for (int y = STEP; y < rows * CELL - STEP; y += STEP) {
        for (int x = STEP; x < cols * CELL - STEP; x += STEP) {
            // Direct neighbors: the bars can be as narrow as two pixels.
            double dx = gray.at(x + 1, y) - gray.at(x - 1, y), dy = gray.at(x, y + 1) - gray.at(x, y - 1);
            auto& cell = cells[y / CELL * cols + x / CELL];
            cell.along += dx * dx, cell.across += dy * dy, cell.both += dx * dy;
        }
    }
    auto direction = [&](int i) { return .5 * std::atan2(2 * cells[i].both, cells[i].along - cells[i].across); };
    for (auto& cell : cells) {
        double sum = cell.along + cell.across, difference = std::hypot(cell.along - cell.across, 2 * cell.both);
        cell.isBars = sum / (CELL * CELL / (STEP * STEP)) > 700 && difference > .4 * sum;
    }
    std::vector<Frame> places;
    std::vector<double> strengths;
    for (int i = 0; i < cols * rows; i++) {
        if (!cells[i].isBars) continue;
        double angle = direction(i), c = 0, s = 0;
        std::vector<int> group{i};
        cells[i].isBars = false;
        for (size_t k = 0; k < group.size(); k++) {
            int x = group[k] % cols, y = group[k] / cols;
            c += cos(2 * direction(group[k])), s += sin(2 * direction(group[k]));
            for (int v = std::max(0, y - 1); v <= std::min(rows - 1, y + 1); v++) {
                for (int u = std::max(0, x - 1); u <= std::min(cols - 1, x + 1); u++) {
                    int j = v * cols + u;
                    if (!cells[j].isBars || std::abs(sin(direction(j) - angle)) > .25) continue;
                    cells[j].isBars = false;
                    group.push_back(j);
                }
            }
        }
        if (group.size() < 6) continue;
        double turn = .5 * std::atan2(s, c), left = 1e9, right = -1e9, top = 1e9, bottom = -1e9;
        for (int j : group) {
            double x = (j % cols + .5) * CELL, y = (j / cols + .5) * CELL, u = x * cos(turn) + y * sin(turn), v = y * cos(turn) - x * sin(turn);
            left = std::min(left, u), right = std::max(right, u), top = std::min(top, v), bottom = std::max(bottom, v);
        }
        double u = (left + right) / 2, v = (top + bottom) / 2, w = right - left + CELL, h = bottom - top + CELL;
        if (w < 150 || w < 1.1 * h) continue;
        double strength = 0;
        for (int j : group) strength += cells[j].along + cells[j].across;
        strengths.push_back(strength);
        places.push_back({u * cos(turn) - v * sin(turn), u * sin(turn) + v * cos(turn), w * 1.12 + 2 * CELL, h, turn});
    }
    std::vector<size_t> order(places.size());
    std::iota(order.begin(), order.end(), 0);
    std::sort(order.begin(), order.end(), [&](size_t a, size_t b) { return strengths[a] > strengths[b]; });
    std::vector<Frame> sorted;
    for (size_t i : order) sorted.push_back(places[i]);
    return sorted;
}

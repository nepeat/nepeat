// Invert a Quartus DDB edges.csv stream against one or more flat CRAM images.
#include <charconv>
#include <cstdint>
#include <fstream>
#include <iostream>
#include <iterator>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_set>
#include <vector>

using std::string_view;

static string_view take(string_view& input, char separator) {
    const auto cut = input.find(separator);
    const auto part = input.substr(0, cut);
    input.remove_prefix(cut == string_view::npos ? input.size() : cut + 1);
    return part;
}

template<class T>
static T integer(string_view input) {
    T value{};
    const auto parsed = std::from_chars(input.data(), input.data() + input.size(), value);
    if (parsed.ec != std::errc() || parsed.ptr != input.data() + input.size())
        throw std::runtime_error("invalid integer: " + std::string(input));
    return value;
}

struct Condition {
    std::uint32_t address;
    bool value;
};

struct Image {
    std::string name;
    std::string cram;
    std::size_t addressed_matches = 0;
    std::size_t zero_matches = 0;

    Image(string_view spec, std::uint32_t bits) : name(take(spec, '=')) {
        if (name.empty() || name.find_first_of(" \t\r\n") != std::string::npos || spec.empty())
            throw std::runtime_error("expected NAME=FLAT_CRAM");
        std::ifstream file(std::string(spec), std::ios::binary);
        if (!file)
            throw std::runtime_error("cannot open " + std::string(spec));
        cram.assign(std::istreambuf_iterator<char>(file), {});
        if (cram.size() != (bits + std::uint64_t{7}) / 8)
            throw std::runtime_error("wrong CRAM length for " + name);
    }

    bool has(const Condition& bit) const {
        const auto byte = static_cast<unsigned char>(cram[bit.address / 8]);
        return ((byte >> (bit.address % 8)) & 1u) == bit.value;
    }
};

static void scan(std::uint32_t size, std::vector<Image>& images, std::ostream* fixed) {
    std::string line;
    if (!std::getline(std::cin, line) || line != "dst,src,src_edge,redundant,asm_bits")
        throw std::runtime_error("expected the Quartus DDB edges.csv header");

    std::cout << "image\tclassification\tsource\tdestination\tsource_edge\trequirements\n";
    if (fixed)
        *fixed << "source\tdestination\n";
    std::size_t empty = 0, empty_redundant = 0, unsupported = 0, redundant = 0, selectable = 0;
    std::vector<Condition> conditions;
    while (std::getline(std::cin, line)) {
        string_view rest(line);
        const auto dst = integer<std::uint32_t>(take(rest, ','));
        const auto src = integer<std::uint32_t>(take(rest, ','));
        const auto edge = integer<std::uint32_t>(take(rest, ','));
        const auto is_redundant = integer<unsigned>(take(rest, ','));
        if (is_redundant > 1)
            throw std::runtime_error("invalid redundant flag");
        if (rest.empty()) {
            if (is_redundant)
                ++empty_redundant;
            else {
                ++empty;
                if (fixed)
                    *fixed << src << '\t' << dst << '\n';
            }
            continue;
        }
        if (is_redundant) {
            ++redundant;
            continue;
        }

        conditions.clear();
        bool has_high = false;
        bool supported = true;
        while (!rest.empty()) {
            const auto term = take(rest, ' ');
            std::int64_t address{};
            const auto parsed = std::from_chars(term.data(), term.data() + term.size(), address);
            const string_view flags(parsed.ptr, term.data() + term.size() - parsed.ptr);
            if (parsed.ec != std::errc() || address < 0 || address >= size
                || (!flags.empty() && flags != "e" && flags != "eh")) {
                supported = false;
                break;
            }
            const bool value = flags != "e";
            conditions.push_back({static_cast<std::uint32_t>(address), value});
            has_high |= value;
        }
        if (!supported) {
            ++unsupported;
            continue;
        }
        ++selectable;

        for (auto& image : images) {
            bool matches = true;
            for (const auto& condition : conditions) {
                if (!image.has(condition)) {
                    matches = false;
                    break;
                }
            }
            if (!matches)
                continue;
            if (has_high)
                ++image.addressed_matches;
            else
                ++image.zero_matches;
            std::cout << image.name << '\t' << (has_high ? "high" : "all_low") << '\t'
                      << src << '\t' << dst << '\t' << edge << '\t';
            for (std::size_t i = 0; i < conditions.size(); ++i)
                std::cout << (i ? "," : "") << (conditions[i].value ? '+' : '-')
                          << conditions[i].address;
            std::cout << '\n';
        }
    }
    if (!std::cin.eof() || !std::cout || (fixed && !*fixed))
        throw std::runtime_error("input/output error while scanning selectors");
    std::cerr << selectable << " supported selectors, " << unsupported << " unsupported, "
              << empty << " empty, " << empty_redundant << " redundant empty, "
              << redundant << " redundant with conditions\n";
    for (const auto& image : images)
        std::cerr << image.name << ": " << image.addressed_matches << " matching high selectors, "
                  << image.zero_matches << " matching all-low selectors\n";
}

int main(int argc, char** argv) {
    try {
        if (argc < 3) {
            std::cerr << "usage: scan-route-selectors CRAM_BITS [--fixed FILE] NAME=FLAT_CRAM [...]"
                         " < edges.csv > candidates.tsv\n";
            return 2;
        }
        const auto size = integer<std::uint32_t>(argv[1]);
        if (size == 0)
            throw std::runtime_error("CRAM bit count must be positive");
        std::ios::sync_with_stdio(false);
        std::cin.tie(nullptr);
        std::ofstream fixed;
        int first_image = 2;
        if (string_view(argv[2]) == "--fixed") {
            if (argc < 5)
                throw std::runtime_error("expected --fixed FILE followed by at least one image");
            fixed.open(argv[3]);
            if (!fixed)
                throw std::runtime_error("cannot open fixed-edge output");
            first_image = 4;
        }
        std::vector<Image> images;
        std::unordered_set<std::string> names;
        for (int i = first_image; i < argc; ++i) {
            images.emplace_back(argv[i], size);
            if (!names.insert(images.back().name).second)
                throw std::runtime_error("duplicate image name " + images.back().name);
        }
        scan(size, images, fixed.is_open() ? &fixed : nullptr);
    } catch (const std::exception& error) {
        std::cerr << "error: " << error.what() << '\n';
        return 1;
    }
}

#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <map>
#include <string>
#include <string_view>
#include <vector>

/** What the stamp network can write. Place 0 of its output stands for nothing. The order is that of dev/stamps/draw.py. */
constexpr std::string_view LETTERS = " 0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ:/.-,#()&'%$+*";
constexpr int CLASSES = LETTERS.size() + 1;
constexpr double NEVER = -1e9;

/** The logarithms of the probabilities, one row for each step along a line. */
struct Steps {
    int count = 0;
    std::vector<float> values;

    float at(int t, int k) const { return values[t * CLASSES + k]; }

    int best(int t) const {
        auto row = values.begin() + t * CLASSES;
        return std::max_element(row, row + CLASSES) - row;
    }

    std::string text(int from = 0, int to = 1 << 30) const {
        std::string out;
        int before = 0;
        for (int t = from; t < std::min(count, to); t++) {
            int k = best(t);
            if (k && k != before) out += LETTERS[k - 1];
            before = k;
        }
        return out;
    }

    /** How likely the text is, and that for each step. */
    double odds() const {
        double sum = 0;
        for (int t = 0; t < count; t++) sum += at(t, best(t));
        return sum;
    }

    double confidence() const { return count ? odds() / count : NEVER; }
};

struct DateRead {
    std::string text;
    /** How well the letters fit, 0 at best. In a smudge that can be anything, every date fits. */
    double fit = NEVER;
    /** How likely these letters are at all, 0 at best. */
    double odds = NEVER;
    int from = 0, to = 0;
};

/** What stands between the marks of a date: "8/5/2029" is 8, 5 and 2029. */
inline std::vector<std::string> partsOf(const std::string& date) {
    std::vector<std::string> parts(1);
    for (char c : date) {
        if (std::isalnum(static_cast<unsigned char>(c))) parts.back() += c;
        else if (!parts.back().empty()) parts.emplace_back();
    }
    return parts;
}

/** A date without the marks between its parts. "24-JUN-2026" speaks for "24 JUN 2026", not against it, and "8/5/29" for "08/05/29". */
inline std::string bare(const std::string& date) {
    std::string text;
    for (const auto& part : partsOf(date)) text += part.size() == 1 ? '0' + part : part;
    return text;
}

/** "MAR 10 20" and "MAR 2027" can be what is left of "MAR 10 2027", so they do not speak against it. */
inline bool isPartOf(const std::string& piece, const std::string& date) {
    return bare(date).find(bare(piece)) != std::string::npos;
}

/** The letters and digits alone, and as a digit what looks like one. */
inline std::string plainOf(const std::string& text) {
    constexpr std::string_view letters = "OQDIZSGB", digits = "00012568";
    std::string plain;
    for (char c : text) {
        auto i = letters.find(c);
        if (std::isalnum(static_cast<unsigned char>(c))) plain += i == std::string_view::npos ? c : digits[i];
    }
    return plain;
}

/** Where the letters by themselves, without a calendar, say a date, and what goes on around it. */
struct Written {
    /** A number goes on at one of its ends. */
    bool isPiece = false;
    /** A number touches its beginning, or stands there with a mark between. */
    bool isLonger = false;
    /** A number or a mark stands before it, also with a space between. */
    bool isBehind = false;
    /** It ends in an hour or begins with minutes: "18" of "18:04" and "20" of "08:20 21.06.23". */
    bool isClock = false;
};

inline std::vector<Written> placesOf(const std::string& date, const std::string& line) {
    std::string word = plainOf(date), all = plainOf(line), letters;
    /** What stands before each letter: nothing, a space, or a mark that belongs to a number. */
    std::string before;
    char mark = 0;
    for (char c : line) {
        if (std::isalnum(static_cast<unsigned char>(c))) letters += c, before += mark, mark = 0;
        else if (c == ' ') mark = mark ? mark : ' ';
        else mark = c;
    }
    auto isDigit = [](char c) { return c >= '0' && c <= '9'; };
    auto goesOn = [&](size_t i) { return i > 0 && i < all.size() && isDigit(all[i - 1]) && isDigit(all[i]) && (!before[i] || before[i] == '.' || before[i] == '-' || before[i] == '/'); };
    std::vector<Written> places;
    for (size_t at = all.find(word); at != std::string::npos; at = all.find(word, at + 1)) {
        size_t end = at + word.size();
        // "BIS:" ends in a letter that looks like a 5, and is no hour.
        bool isMark = before[at] == '.' || before[at] == '-' || before[at] == '/';
        places.push_back({goesOn(at) || goesOn(end), at > 0 && (isMark || !before[at]) && isDigit(letters[at - 1]), isMark || (at > 0 && isDigit(all[at - 1])),
                          (end < all.size() && before[end] == ':' && isDigit(all[end])) || (at > 0 && before[at] == ':' && isDigit(word[0]) && isDigit(letters[at - 1]))});
    }
    return places;
}

/**
 * Whether a line says this date and no number goes on around it. The best date that exists can be a piece of one that does
 * not: "27-02-30" of "2027-02-30". With isFirst no number and no mark may stand before it at all.
 */
inline bool isWritten(const std::string& date, const std::string& line, bool isFirst = false) {
    auto places = placesOf(date, line);
    return std::any_of(places.begin(), places.end(), [&](const Written& place) { return !place.isPiece && !place.isClock && !(isFirst && place.isBehind); });
}

/**
 * Finds the dates that a line can say. Only days that exist in a form that packages have are compared, each at its best
 * place in the line. What stands before and after is free, but costs something, so that "2025" is not taken for "20".
 */
class DateSearch {
    static constexpr double OTHER_TEXT = 1.5, INSIDE = 12, RANGE = 12, UNUSUAL_YEAR = 2.5;
    using Parts = std::vector<std::string>;

    /** A place on the way: just after a letter, or after a pause that followed it, and where the date began. */
    struct Place {
        double on = NEVER, off = NEVER;
        int onFrom = 0, offFrom = 0;
    };

    /** All places where the letters so far can end, from step "first" on. The others are too bad to go on from. */
    struct Path {
        int first = 0;
        std::vector<Place> places;
        char last = 0;
        double hope = NEVER;
    };

    const Steps& steps;
    int firstYear;
    const bool isRough;
    /** How badly a date may fit, and how much may be tried for each form. A line that can be read needs much less. */
    const double worst;
    const int tries;
    std::vector<double> top, other;
    /** Whether a number goes on right after a step, or was there right before it. */
    std::vector<bool> digitAfter, digitBefore, dayBefore, markBefore, clockAfter;
    std::vector<std::array<double, 128>> letter;
    double most = NEVER;
    int left = 0;
    bool isPartial = false;
    std::map<std::string, std::pair<double, DateRead>> found;

    /** A place that takes a digit takes the letter that looks the same too, and the other way round. */
    static std::string_view alike(char c) {
        switch (c) {
            case '0': case 'O': return "0OQD";
            case '1': case 'I': return "1I";
            case '2': return "2Z";
            case '5': case 'S': return "5S";
            case '6': case 'G': return "6G";
            case '8': case 'B': return "8B";
            default: return {};
        }
    }

    /** Adds a letter, when this many are still to come after it. */
    Path extend(const Path& path, char c, size_t letters) {
        left--;
        Path next{path.first, {}, c, NEVER};
        int size = path.places.size();
        next.places.reserve(size + 8);
        next.places.push_back({});
        double least = most - RANGE - OTHER_TEXT * letters;
        for (int t = path.first; t < steps.count; t++) {
            int i = t - path.first;
            Place from = i < size ? path.places[i] : Place{}, last = next.places.back(), now;
            double direct = path.last == c ? NEVER : from.on;
            now.on = last.on, now.onFrom = last.onFrom;
            if (from.off > now.on) now.on = from.off, now.onFrom = from.offFrom;
            if (direct > now.on) now.on = direct, now.onFrom = from.onFrom;
            now.on += letter[t][int(c)];
            bool isOff = last.off > last.on;
            now.off = (isOff ? last.off : last.on) + steps.at(t, 0), now.offFrom = isOff ? last.offFrom : last.onFrom;
            keep(now.on, now.onFrom, t + 1, least, next.hope);
            keep(now.off, now.offFrom, t + 1, least, next.hope);
            next.places.push_back(now);
            if (i >= size && now.on == NEVER && now.off == NEVER) break;
        }
        next.hope += OTHER_TEXT * letters;
        size_t skip = 0;
        while (skip < next.places.size() && next.places[skip].on == NEVER && next.places[skip].off == NEVER) skip++;
        next.places.erase(next.places.begin(), next.places.begin() + skip);
        next.first += skip;
        return next;
    }

    /** Drops a place when the date fits too badly there, or when a better one is known already. */
    void keep(double& score, int from, int t, double least, double& hope) const {
        double all = score + other[steps.count] - other[t];
        if (score < NEVER / 2 || score - other[from] - (top[t] - top[from]) < -worst || all < least) score = NEVER;
        else hope = std::max(hope, all);
    }

    void finish(const Path& path, const std::string& text) {
        double score = NEVER;
        DateRead read;
        double usual = isUsual(text) ? 0 : UNUSUAL_YEAR;
        for (size_t i = 0; i < path.places.size(); i++) {
            int t = path.first + i, from = path.places[i].onFrom;
            double on = path.places[i].on;
            // In "02.02. 18:17" the 18 is an hour.
            if (on == NEVER || clockAfter[t]) continue;
            double all = on + other[steps.count] - other[t] - (digitAfter[t] ? INSIDE : 0)
                - (digitBefore[from] && isDigit(text[0]) ? INSIDE : 0) - (dayBefore[from] && isMonthOnly(text) ? INSIDE : 0)
                - (markBefore[from] && isNumberMonth(text) ? INSIDE : 0) - usual;
            if (all <= score) continue;
            score = all;
            read = {text, on - other[from] - (top[t] - top[from]), on - other[from], from, t};
        }
        if (score <= NEVER / 2) return;
        auto& known = found.try_emplace(bare(text), NEVER, DateRead{}).first->second;
        if (score > known.first) known = {score, read};
        most = std::max(most, score);
    }

    void go(const std::vector<Parts>& form, size_t part, const Path& path, const std::string& text) {
        if (part == form.size()) return finish(path, text);
        if (left <= 0) {
            isPartial = true;
            return;
        }
        struct Way { Path path; std::string text; };
        std::vector<Way> ways;
        auto isHopeless = [&](double reach) { return reach < most - RANGE || reach < NEVER / 2; };
        size_t later = 0;
        for (size_t i = part + 1; i < form.size(); i++) later += form[i].back().size();
        // Words that begin alike share that part of the way: "2025" and "2026", "11" and "12".
        std::vector<Path> way{path};
        std::string_view before;
        for (const auto& word : form[part]) {
            size_t same = 0;
            while (same < std::min(word.size(), before.size()) && word[same] == before[same]) same++;
            before = word;
            way.resize(std::min(way.size(), same + 1));
            while (way.size() <= word.size() && !isHopeless(way.back().hope))
                way.push_back(extend(way.back(), word[way.size() - 1], word.size() - way.size() + later));
            if (way.size() == word.size() + 1 && !isHopeless(way.back().hope)) ways.push_back({way.back(), text + word});
        }
        std::sort(ways.begin(), ways.end(), [](const Way& a, const Way& b) { return a.path.hope > b.path.hope; });
        for (const auto& way : ways) {
            if (way.path.hope < most - RANGE) break;
            go(form, part + 1, way.path, way.text);
        }
    }

    static bool isDigit(char c) { return c >= '0' && c <= '9'; }

    /** Food in a home is seldom older than a few years, or good for longer than some. That decides between two that are as likely. */
    bool isUsual(const std::string& text) const {
        bool isFirst = isYearFirst(text);
        int year = 2000 + std::stoi(isFirst ? text.substr(2, 2) : text.substr(text.size() - 2));
        return year >= firstYear + 7 && year <= firstYear + 17;
    }

    static int monthOf(std::string_view name) {
        constexpr std::string_view names = "JANFEBMARAPRMAYJUNJULAUGSEPOCTNOVDEC";
        for (int m = 0; m < 12; m++) if (name == names.substr(m * 3, 3)) return m + 1;
        return 0;
    }

    static bool isYearFirst(const std::string& text) {
        return text.size() > 5 && std::all_of(text.begin(), text.begin() + 4, isDigit) && !std::isalnum(static_cast<unsigned char>(text[4]));
    }

public:
    /** "06/2029", which can also be the end of "11/06/2029". */
    static bool isNumberMonth(const std::string& text) {
        auto parts = partsOf(text);
        return parts.size() == 2 && isDigit(parts[0][0]) && parts[1].size() == 4 && isDigit(parts[1][0]);
    }

    /** "06/2029" and "8/5/2029" are what is left of "11/06/2029" and "18/5/2029" when the line was found too short. */
    static bool isShort(const std::string& text) {
        auto parts = partsOf(text);
        return isMonthOnly(text) || isNumberMonth(text) || parts[0].size() == 1 || parts.back().size() == 1;
    }

    /** "12 05 29" could be any three numbers, and "1-13-23" is how a street in Tokyo is written. */
    static bool isLoose(const std::string& text) {
        auto parts = partsOf(text);
        bool isNumbers = parts.size() == 3 && std::all_of(text.begin(), text.end(), [](char c) { return isDigit(c) || c == ' ' || c == '-'; });
        return isNumbers && parts[0].size() < 3 && parts[2].size() < 3 && (text.find(' ') != std::string::npos || parts[0].size() == 1 || parts[1].size() == 1);
    }

    static bool isMonthOnly(const std::string& text) {
        return !isDigit(text[0]) && std::count_if(text.begin(), text.end(), isDigit) == 4 && text.substr(text.size() - 4, 2) == "20"
            && isDigit(text[text.size() - 1]) && text[text.size() - 3] == '0';
    }

    /** A rough search is for finding the lines that are worth a full one. */
    DateSearch(const Steps& steps, int thisYear, bool isRough = false)
        : steps(steps), firstYear(thisYear - 10), isRough(isRough), worst(isRough ? 10 : 14), tries(isRough ? 500 : 8000), top(steps.count + 1), other(steps.count + 1),
          digitAfter(steps.count + 1), digitBefore(steps.count + 1), dayBefore(steps.count + 1), markBefore(steps.count + 1), clockAfter(steps.count + 1), letter(steps.count) {
        int before = 0;
        for (int t = 0; t < steps.count; t++) {
            int k = steps.best(t);
            top[t + 1] = top[t] + steps.at(t, k);
            other[t + 1] = other[t] + steps.at(t, k) - (k > 1 && k != before ? OTHER_TEXT : 0);
            before = k;
            digitBefore[t + 1] = k ? k > 1 && isDigit(LETTERS[k - 1]) : digitBefore[t];
            dayBefore[t + 1] = k > 1 ? digitBefore[t + 1] : dayBefore[t];
            markBefore[t + 1] = k > 1 ? std::string_view("/.-").find(LETTERS[k - 1]) != std::string_view::npos : markBefore[t];
            for (size_t i = 0; i < LETTERS.size(); i++) letter[t][int(LETTERS[i])] = steps.at(t, i + 1);
            auto single = letter[t];
            for (char c : LETTERS) {
                double sum = 0;
                for (char same : alike(c)) sum += std::exp(single[int(same)]);
                if (sum > 0) letter[t][int(c)] = std::log(sum);
            }
        }
        for (int t = steps.count - 1; t >= 0; t--) {
            int k = steps.best(t);
            bool isNew = k && (!t || k != steps.best(t - 1));
            digitAfter[t] = isNew ? k > 1 && isDigit(LETTERS[k - 1]) : digitAfter[t + 1];
            clockAfter[t] = isNew ? LETTERS[k - 1] == ':' && digitAfter[t + 1] : clockAfter[t + 1];
        }
    }

    /** The dates that are possible at all, the best first. The first value is the score, for comparing them with each other. */
    std::vector<std::pair<double, DateRead>> run() {
        if (steps.count < 5) return {};
        Parts named, months, days, years, shortYears, gap{"", " "};
        for (std::string_view all = "JANFEBMARAPRMAYJUNJULAUGSEPOCTNOVDEC"; !all.empty(); all.remove_prefix(3)) named.emplace_back(all.substr(0, 3));
        auto two = [](int n) { return std::string{char('0' + n / 10 % 10), char('0' + n % 10)}; };
        for (int m = 1; m <= 12; m++) months.push_back(two(m));
        for (int d = 1; d <= 31; d++) days.push_back(two(d));
        // "8/5/29" as well as "08/05/29". In order, so that words that begin alike are next to each other.
        auto monthsShort = months, daysShort = days;
        for (int n = 1; n <= 9; n++) monthsShort.push_back(std::to_string(n)), daysShort.push_back(std::to_string(n));
        std::sort(monthsShort.begin(), monthsShort.end());
        std::sort(daysShort.begin(), daysShort.end());
        for (int y = firstYear; y <= firstYear + 20; y++) {
            years.push_back(std::to_string(y));
            shortYears.push_back(two(y));
        }
        std::vector<std::vector<Parts>> forms{
            {named, gap, days, gap, years}, {days, gap, named, gap, years}, {named, gap, days, gap, shortYears},
            {days, gap, named, gap, shortYears}, {named, gap, years},
        };
        for (std::string separator : {"/", ".", "-"}) {
            Parts between{separator};
            for (const auto& year : {years, shortYears}) {
                forms.push_back({days, between, named, between, year});
                forms.push_back({named, between, days, between, year});
                forms.push_back({monthsShort, between, daysShort, between, year});
                forms.push_back({daysShort, between, monthsShort, between, year});
            }
            forms.push_back({years, between, monthsShort, between, daysShort});
            forms.push_back({months, between, years});
        }
        for (const auto& year : {years, shortYears}) {
            forms.push_back({months, {" "}, days, {" "}, year});
            forms.push_back({days, {" "}, months, {" "}, year});
        }
        forms.push_back({named, {" "}, days, {",", ", "}, years});
        Path start{0, std::vector<Place>(steps.count + 1), 0, other[steps.count] + 99};
        for (int t = 0; t <= steps.count; t++) start.places[t] = {other[t], NEVER, t, t};
        for (const auto& form : forms) {
            left = tries;
            go(form, 0, start, "");
            // A smudge fits very many dates, so it says none.
            if (isPartial && !isRough) return {};
        }
        std::vector<std::pair<double, DateRead>> result;
        for (const auto& [key, read] : found) if (isDay(read.second.text)) result.push_back(read);
        std::sort(result.begin(), result.end(), [](const auto& a, const auto& b) { return a.first > b.first; });
        return result;
    }

    /** False for a day that its month does not have. With numbers only, either of the first two can be the month. */
    static bool isDay(const std::string& text) {
        std::string digits;
        int month = 0;
        for (size_t i = 0; i < text.size(); i++) {
            if (text[i] >= '0' && text[i] <= '9') digits += text[i];
            else if (!month && i + 3 <= text.size()) month = monthOf(std::string_view(text).substr(i, 3));
        }
        constexpr int length[] = {31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
        auto exists = [&](int year, int m, int d) { return m >= 1 && m <= 12 && d >= 1 && d <= length[m - 1] + (m == 2 && year % 4 == 0); };
        if (month) {
            if (digits.size() == 4 && !(text[0] >= '0' && text[0] <= '9') && digits.starts_with("20")) return true;
            return exists(std::stoi(digits.substr(2)), month, std::stoi(digits.substr(0, 2)));
        }
        auto parts = partsOf(text);
        int a = std::stoi(parts[0]), b = std::stoi(parts[1]);
        if (parts.size() == 2) return exists(b, a, 1);
        int c = std::stoi(parts[2]);
        return isYearFirst(text) ? exists(a, b, c) : exists(c, a, b) || exists(c, b, a);
    }
};

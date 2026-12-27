#pragma once
#include <cstdint>
#include <map>
#include <string>
#include <string_view>
#include <vector>

namespace land {
// Scene-local presentation data. A single color may describe a group of paths
// with different feature names, or both a point and a path.
enum class Symbol { Line, Point, Area };
// A color-specific meaning wins over the general one for a layer and
// shape. Preserve the original feature text for unknown styles and IDs.
inline std::string symbolLabel(std::string_view layer, Symbol shape, uint32_t color,
                               const std::string& fallback) {
    struct Rule {
        std::string_view layer;
        Symbol shape;
        uint32_t color;
        const char* label;
    };
    static constexpr Rule rules[] = {
#include "LegendSymbols.inc"
    };
    const char* generic = nullptr;
    for (const auto& rule : rules) {
        if (rule.layer != layer || rule.shape != shape)
            continue;
        if (rule.color == color)
            return rule.label;
        if (!rule.color)
            generic = rule.label;
    }
    return generic ? std::string(generic) : fallback;
}

struct Swatch {
    uint32_t color;
    Symbol symbol;
    std::string label;
    bool example = false;
};

class Legend {
    std::map<std::pair<uint32_t, Symbol>, size_t> keys;

  public:
    std::vector<Swatch> items;
    void add(uint32_t color, Symbol symbol, const std::string& label) {
        auto [it, fresh] = keys.try_emplace(std::make_pair(color, symbol), items.size());
        if (fresh)
            items.push_back({color, symbol, label});
        else if (items[it->second].label != label)
            items[it->second].example = true;
    }
};
} // namespace land

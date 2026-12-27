#include "Legend.hpp"
#include <cassert>
#include <fstream>
#include <nlohmann/json.hpp>

using namespace land;

int main(int argc, char** argv) {
    // Exercise every shared rule against the compiled table, including both
    // shape variants at one color and exact matches overriding wildcards.
    assert(argc == 2);
    std::ifstream file(argv[1]);
    const auto rules = nlohmann::json::parse(file);
    assert(!rules.empty());
    for (const auto& rule : rules) {
        std::string id = rule.at("layer"), color = rule.at("color");
        Symbol shape = rule.at("symbol") == "point" ? Symbol::Point : Symbol::Line;
        uint32_t ink = color == "*" ? 0xff123456u : 0xff000000u | std::stoul(color.substr(1), nullptr, 16);
        assert(symbolLabel(id, shape, ink, "Feature") == rule.at("label").get<std::string>());
    }
    assert(symbolLabel("flow", Symbol::Line, 0xffa6caffu, "Runoff · edge") == "Incomplete catchment");
    assert(symbolLabel("flow", Symbol::Point, 0xffa6caffu, "Station") == "Station");
    assert(symbolLabel("custom", Symbol::Line, 0xffa6caffu, "Stream") == "Stream");
    Legend key;
    for (auto shape : {Symbol::Line, Symbol::Point, Symbol::Point})
        key.add(0xffffd15au, shape, symbolLabel("keylines", shape, 0xffffd15au, "K01"));
    assert(key.items.size() == 2);
    assert(key.items[0].label == "Keylines" && key.items[1].label == "Valley keypoint");
}

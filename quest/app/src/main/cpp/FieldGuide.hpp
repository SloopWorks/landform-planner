#pragma once
#include "Legend.hpp"
#include <algorithm>
#include <array>
#include <string>
#include <vector>

namespace land {
enum Section { View, Layers, Edit, Team, Details, Ask, Guide, LegendView };
inline constexpr const char* tabs[] = {"View", "Layers", "Edit", "Team", "Details", "Ask"};
// Append a card to register it. Target a real panel, so "Try" always uses the
// same actions and availability checks as normal navigation. Advance the
// edition only for a material change to first-use controls or safety.
inline constexpr int guideEdition = 3;
struct Card {
    const char *title, *description, *action;
    Section destination;
    int page = 0;
};
inline constexpr Card guideCards[] = {
    {"Welcome to Landform",
     "Aim the ring. When the button turns gold, pinch index to thumb or press a trigger. "
     "For head aim, hold a middle finger pinch, then release.",
     "Open view", View},
    {"Keep the map in reach",
     "Look down for the table and ahead for controls. Press A or tap a middle pinch for the menu. "
     "B or a ring pinch goes back. Home fits the table.",
     "Move the table", View, 1},
    {"Arrange your panels",
     "Hold Move or Size on a panel. Drag right for width and down for height. Release to save on this "
     "headset. Reset layout restores all panel positions and sizes.",
     "Open view", View},
    {"Turn and zoom",
     "Close the menu. Pinch both index fingers to your thumbs. Turn your hands around the table center. "
     "Spread to enlarge or bring them together to shrink. Release both.",
     "Zoom controls", View, 1},
    {"A room or a horizon",
     "Switch AR and VR without moving the table. Try a black studio or a forest skyline. The scenery is "
     "decorative and stays outside your survey.",
     "Choose a setting", View, 3},
    {"Read the landscape",
     "Choose Legend on the strip to keep the key above the map. Use the arrows to page through visible "
     "symbols. Hold Move to place it beside the study.",
     "Explore layers", Layers},
    {"Inspect a point",
     "Point at a line, flag or ground. When it lights up, pinch once or press a trigger to open Details. "
     "Use the arrows to read notes and sources.",
     "See study details", Details},
    {"Ask about the property",
     "Try Show soil levels, Show groundwater or Summarize geodata sources. Use the buttons or tap Listen "
     "for one on-device English command.",
     "Open Ask", Ask},
    {"Mark a plan",
     "Place a pin or sketch a path. Use Edit to save after two points. In a shared project your marks go "
     "to other members. Demo marks stay local.",
     "Explore editing", Edit},
    {"Join a planning session",
     "Pair from Team using your phone or laptop. Opening a shared project shows your name. Share a pointer "
     "to indicate the same point on different tables.",
     "Open Team", Team},
    {"Use the field view carefully",
     "Only align known marks from a safe, stationary position with tracking and passthrough. Check a third "
     "mark. Never use this estimate to stake work.",
     "Review controls", View},
};
struct LayerPage {
    std::string title;
    std::vector<int> rows;
};
// Unknown providers remain reachable in Context. IDs come from the AR layer registry.
inline int category(const std::string& id) {
    if (id == "wells" || id == "flow" || id == "checks" || id == "flood" || id == "water" ||
        id == "atlas-nwi" || id == "atlas-usgs3dhp")
        return 1;
    if (id == "soil" || id == "geology" || id == "logs")
        return 2;
    if (id == "boundary" || id == "keylines" || id == "guides" || id == "manual" || id == "graded" ||
        id == "contours" || id == "design" || id == "edits" || id == "issues" || id == "transects" ||
        id == "reference")
        return 0;
    return 3;
}
struct Reading {
    std::string title, text;
    int layer = -1;
    std::vector<Swatch> legend;
};
// Four rows fit the paragraph space above the existing controls.
inline constexpr size_t legendRows = 4;
inline void legendPages(std::vector<Reading>& into, const std::string& title,
                        const std::vector<Swatch>& items, int layer = -1) {
    for (size_t i = 0; i < items.size(); i += legendRows) {
        const size_t end = std::min(i + legendRows, items.size());
        into.push_back({title, "", layer, {items.begin() + i, items.begin() + end}});
    }
}
// Split at word boundaries without breaking UTF-8 sequences. Limit each screen
// to a short paragraph. Longer source records continue on subsequent pages.
inline void paragraphs(std::vector<Reading>& into, const std::string& title, std::string text,
                       int index = -1) {
    while (!text.empty()) {
        size_t end = std::min(text.size(), size_t(140));
        if (end < text.size()) {
            auto line = text.rfind('\n', end);
            auto space = text.rfind(' ', end);
            if (line != std::string::npos && line > 0)
                end = line;
            else if (space != std::string::npos && space > 80)
                end = space;
            while (end > 0 && (text[end] & 0xc0) == 0x80)
                --end;
        }
        into.push_back({title, text.substr(0, end), index});
        text.erase(0, end);
        auto start = text.find_first_not_of(" \n\t");
        text.erase(0, start);
    }
}
} // namespace land

#pragma once
#include <algorithm>
#include <cstdint>
#include <nlohmann/json.hpp>
#include <string>
#include <vector>

namespace land {
// A property owns one room and one survey. Project switches and the current
// destination are local choices keyed by layer ID, never by list position.
struct ProjectLayers {
    using Json = nlohmann::json;
    struct Entry {
        std::string id, name, author;
        bool visible = true;
        bool operator==(const Entry&) const = default;
    };
    std::vector<Entry> rows{{"", "General", ""}};
    size_t active = 0;
    struct Choices {
        int64_t session{};
        std::string project, target;
        std::vector<std::string> hidden;
    };
    // Only transport the switches and target through a scene replacement.
    // The refreshed catalog supplies all names, authors and available IDs.
    std::vector<std::string> hidden() const {
        std::vector<std::string> ids;
        for (const auto& row : rows)
            if (!row.visible)
                ids.push_back(row.id);
        return ids;
    }
    bool applyHidden(const std::vector<std::string>& ids) {
        bool changed = false;
        for (auto& row : rows) {
            bool visible = std::find(ids.begin(), ids.end(), row.id) == ids.end();
            changed |= visible != row.visible;
            row.visible = visible;
        }
        return changed;
    }
    Choices choices(const Json& room) const {
        return {room.value("projectSession", int64_t{}), room.value("projectId", ""), target().id, hidden()};
    }
    void restore(const Json& room, const Choices& saved) {
        if (!saved.session || saved.session != room.value("projectSession", int64_t{}) ||
            saved.project.empty() || saved.project != room.value("projectId", ""))
            return;
        for (size_t i = 0; i < rows.size(); ++i) {
            auto& row = rows[i];
            row.visible = std::find(saved.hidden.begin(), saved.hidden.end(), row.id) == saved.hidden.end();
            if (row.id == saved.target)
                active = i;
        }
    }
    const Entry& target() const { return rows.at(active); }
    const Entry* find(const std::string& id) const {
        auto i = std::find_if(rows.begin(), rows.end(), [&](const Entry& row) { return row.id == id; });
        return i == rows.end() ? nullptr : &*i;
    }
    const Entry* layer(const Json& mark) const { return find(mark.value("layerId", "")); }
    bool visible(const Json& mark) const {
        auto row = layer(mark);
        return row && row->visible;
    }
    bool update(const Json& catalog) {
        ProjectLayers next;
        next.rows.front().visible = rows.front().visible;
        for (const auto& row : catalog) {
            const auto id = row.value("id", "");
            if (id.empty() || next.find(id))
                continue;
            auto old = find(id);
            if (target().id == id)
                next.active = next.rows.size();
            next.rows.push_back({id, row.at("name"), row.value("author", ""), !old || old->visible});
        }
        if (rows == next.rows)
            return false;
        *this = std::move(next);
        return true;
    }
    // Two rows per six-cell menu, each with a visibility and a target control.
    int pages() const { return int((rows.size() + 1) / 2); }
    bool showAll() {
        bool changed = false;
        for (auto& row : rows) {
            changed |= !row.visible;
            row.visible = true;
        }
        return changed;
    }
};
} // namespace land

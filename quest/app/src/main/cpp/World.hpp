#pragma once
#include "Spatial.hpp"
#include <nlohmann/json.hpp>
#include <string>
#include <cstdint>

namespace land {
using Json = nlohmann::json;
using std::string;
using std::to_string;
using std::vector;
inline V fromWire(const Json& p) {
    return {p.at(0), p.at(2), p.at(1)};
}
inline Json onWire(V v) {
    return {v.x, v.z, v.y};
}
inline uint32_t argb(const string& s) {
    return s.size() == 7 && s[0] == '#' ? 0xff000000u | uint32_t(std::strtoul(s.c_str() + 1, nullptr, 16))
                                        : 0xff95efce;
}
inline V rgb(uint32_t c) {
    return V{float((c >> 16) & 255), float((c >> 8) & 255), float(c & 255)} * (1.f / 255.f);
}
constexpr V gold{1, .8f, .28f}, aqua{.48f, 1, .85f}, white{1, 1, 1};
struct Segment {
    V start, end, color;
    float width;
};
using Lines = vector<Segment>;
inline void flag(Lines& dst, V p, V color, float size) {
    V top = p + up * size;
    dst.push_back({p, top, color, 3});
    dst.push_back({top, top + V{size * .46f, -size * .13f, 0}, color, 7});
    dst.push_back({top, top + V{0, -size * .13f, size * .46f}, color, 7});
}
struct Layer {
    string title;
    uint32_t color;
    bool visible;
    Lines lines;
    vector<V> markers;
    vector<string> markerNames;
    // Ranges avoid a copy of the feature name on every small line segment.
    struct Path {
        size_t begin, end;
        string name;
    };
    vector<Path> paths;
};
struct Person {
    string name;
    uint32_t color;
    optional<V> point;
};
struct Inputs {
    V head, forward;
    optional<Ray> ray;
    float turn{}, zoom{}, east{}, north{};
    bool click{}, menu{}, back{}, reset{}, finish{}, hands{};
};
struct Label {
    string text;
    uint32_t color;
    Quad surface;
};
enum class Mode { Table, Studio, Walk, AlignA, AlignB, Field };
enum class Tool { Look, Pin, Path, Teleport, MarkA, MarkB, ConfirmFlags, Point };
class World {
    static constexpr const char* types[] = {"Site note", "Water", "Planting", "Access", "Erosion"};
    static constexpr const char* colors[] = {"#ffd15a", "#54d9ff", "#8cf8b6", "#eceaf5", "#ffa278"};
    int kind = 0, tab = 0, page = 0, hover = -1;
    string pendingDelete, notice, terrainNote;
    bool fieldEligible = false;
    float noticeDuration = 0;
    vector<V> draft;
    optional<V> flagA, flagB, candidate;
    V realA;
    Json state = Json::object();
    V forward{0, 0, -1}, head;
    bool needsReset = true, menuOpen = false, useHands = false;
    Mode mode;
    Tool tool = Tool::Look;
    bool table() const { return mode == Mode::Table || mode == Mode::Studio; }
    bool aligning() const { return mode == Mode::AlignA || mode == Mode::AlignB; }
    bool writable() const {
        auto role = state.value("role", "");
        return ready() && (role == "owner" || role == "editor" || role == "demo");
    }
    bool shared() const { return !state.value("projectId", "").empty(); }
    bool ready() const {
        return sceneVersion > 0 && sceneVersion == state.value("sceneVersion", int64_t{0}) &&
               !terrain.indices.empty();
    }
    string fieldDistance() const {
        long dm = std::lround((*flagB - *flagA).planar() * metres * 10);
        return to_string(dm / 10) + "." + to_string(dm % 10) + " m";
    }
    bool canAlign() const {
        return fieldEligible && hasMR && hasStage && ready() && flagA && flagB &&
               (*flagB - *flagA).planar() * metres >= 3;
    }
    string modeName() const {
        if (ready() && !fieldEligible)
            return "OVERVIEW ONLY";
        switch (mode) {
        case Mode::Table:
            return "TABLETOP";
        case Mode::Studio:
            return "VR STUDIO";
        case Mode::Walk:
            return "VR · LIFE SIZE";
        case Mode::Field:
            return "FIELD · ESTIMATE";
        default:
            return "ALIGN FLAGS";
        }
    }
    void issue(Json message) {
        message["sceneVersion"] = sceneVersion;
        message["projectId"] = state.value("projectId", "");
        outbox.push_back(std::move(message));
    }
    void notify(string s) {
        notice = std::move(s);
        noticeDuration = 3;
    }
    void clearTool() {
        if (tool == Tool::Point && shared())
            issue({{"op", "cursor"}});
        tool = Tool::Look;
        pendingDelete.clear();
        draft.clear();
        candidate.reset();
    }
    void select(Tool t) {
        clearTool();
        tool = t;
        menuOpen = false;
        noticeDuration = 0;
    }
    void recenter() {
        clearTool();
        if (!table() || (!hasMR && mode == Mode::Table))
            mode = hasMR ? Mode::Table : Mode::Studio;
        placement = {terrain.center, head + forward * 1.2f - up * .48f, 1.35f / terrain.span,
                     std::atan2(forward.x, -forward.z), 2.f};
        menuOpen = false;
        needsReset = false;
    }
    void panel() {
        menuOpen = !menuOpen;
        pendingDelete.clear();
        hover = -1;
        menuQuad = {head + forward * 1.28f - up * .06f, cross(forward, up) * 1.24f, up * .758f};
    }
    void save() {
        if (!writable() || draft.empty() || (tool == Tool::Path && draft.size() < 2))
            return;
        auto points = Json::array();
        for (V p : draft)
            points.push_back(onWire(p));
        issue({{"op", tool == Tool::Pin ? "pin" : "line"},
               {"label", types[kind]},
               {"color", colors[kind]},
               {"points", points}});
        select(Tool::Look);
        notify("Saving · " + string(types[kind]));
    }
    string inspect(V p) const {
        string label = "Elevation";
        float nearest = table() ? .024f / placement.scale : 2.2f;
        auto test = [&](V a, V b, const string& name) {
            V edge = b - a;
            float t = std::clamp(dot(p - a, edge) / std::max(.00001f, dot(edge, edge)), 0.f, 1.f);
            float d = (p - (a + edge * t)).length();
            if (d < nearest) {
                nearest = d;
                label = name;
            }
        };
        for (const auto& layer : layers)
            if (layer.visible) {
                for (auto& path : layer.paths)
                    for (size_t n = path.begin; n < path.end; n++) {
                        auto& segment = layer.lines[n];
                        test(segment.start, segment.end, path.name);
                    }
                for (size_t n = 0; n < layer.markers.size(); n++)
                    test(layer.markers[n], layer.markers[n], layer.markerNames[n]);
            }
        for (const auto& pin : pins) {
            auto& pts = pin.at("points");
            auto name = pin.value("label", "Mark") + " · " + pin.value("author", "Team");
            for (size_t j = 0; j < pts.size(); j++)
                test(fromWire(pts[j ? j - 1 : 0]), fromWire(pts[j]), name);
        }
        return to_string(std::lround(p.y)) + " ft    ·    " + label;
    }
    void choose(const V& p) {
        switch (tool) {
        case Tool::Teleport: {
            V floor = head - up * 1.58f;
            if (hasStage && head.y > .45f)
                floor.y = 0;
            placement = {p, floor, metres, placement.yaw};
            mode = Mode::Walk;
            page = 0;
            break;
        }
        case Tool::Pin:
            draft = {p};
            save();
            break;
        case Tool::Path:
            if (draft.size() < 256)
                draft.push_back(p);
            if (draft.size() == 256)
                notify("Limit reached · X saves the path");
            break;
        case Tool::MarkA:
            candidate = p;
            tool = Tool::MarkB;
            break;
        case Tool::MarkB:
            if ((p - *candidate).planar() * metres < 3) {
                notify("Use a baseline of at least 3 m");
                break;
            }
            flagA = candidate;
            flagB = p;
            select(Tool::Look);
            notify("Flags saved for this view · View → Field");
            break;
        case Tool::ConfirmFlags:
            if (canAlign()) {
                select(Tool::Look);
                mode = Mode::AlignA;
            }
            break;
        case Tool::Point:
            issue({{"op", "cursor"}, {"point", onWire(p)}});
            notify("Pointer queued · B stops sharing");
            break;
        case Tool::Look:
            notify(inspect(p));
            break;
        }
    }
    void calibrate(const V& p) {
        if (mode == Mode::AlignA) {
            realA = p;
            mode = Mode::AlignB;
            return;
        }
        auto next = align(*flagA, *flagB, realA, p);
        if (!next) {
            notify("Flag spacing mismatch · retry B or press B");
            return;
        }
        placement = *next;
        mode = Mode::Field;
        notify("Approximate only · Y returns to table");
    }
    int pages() const {
        int count = tab == 0   ? (table() ? 2 : 1)
                    : tab == 1 ? (int(layers.size()) + 5) / 6
                    : tab == 3 ? (int(projects.size()) + 2) / 3
                               : 1;
        return std::max(1, count);
    }
    const Json* removable() const {
        if (!writable())
            return nullptr;
        for (auto it = pins.rbegin(); it != pins.rend(); ++it)
            if (it->value("canDelete", !shared()))
                return &*it;
        return nullptr;
    }
    void button(int key) {
        if (key == 30) {
            panel();
            return;
        }
        if (key >= 10 && key <= 13) {
            tab = key - 10;
            page = 0;
            pendingDelete.clear();
            return;
        }
        if (key == 26 || key == 27) {
            page = (page + pages() + (key == 26 ? -1 : 1)) % pages();
            return;
        }
        int i = key - 20;
        if (!hud.contains("cells") || i < 0 || i >= 6 || !hud["cells"][i].is_object() ||
            !hud["cells"][i].value("enabled", true))
            return;
        if (tab == 0) {
            if (page == 1 && table()) {
                if (i < 2)
                    placement.scale = std::clamp(placement.scale * (i == 0 ? .78f : 1.28f),
                                                 .3f / terrain.span, 7.5f / terrain.span);
                else if (i < 4)
                    placement.yaw += (i == 2 ? -pi : pi) / 8;
                else
                    placement.anchor.y = std::clamp(placement.anchor.y + (i == 4 ? -.08f : .08f),
                                                    head.y - 1.2f, head.y + .2f);
                return;
            }
            if (i == 3 && !canAlign())
                return;
            switch (i) {
            case 0:
                mode = Mode::Table;
                recenter();
                break;
            case 1:
                mode = Mode::Studio;
                recenter();
                break;
            case 2:
                select(Tool::Teleport);
                break;
            case 3:
                mode = Mode::Table;
                recenter();
                select(Tool::ConfirmFlags);
                // Enlarge the suggested pair for an explicit real-world check before calibration.
                placement.origin = (*flagA + *flagB) * .5f;
                placement.exaggeration = 1;
                placement.scale =
                    std::clamp(.4f / (*flagA - *flagB).planar(), 1.35f / terrain.span, 7.5f / terrain.span);
                break;
            case 4:
                aerial = !aerial;
                break;
            case 5:
                placement.exaggeration = placement.exaggeration == 4 ? 1 : placement.exaggeration * 2;
                break;
            }
        } else if (tab == 1) {
            if (size_t(page * 6 + i) >= layers.size())
                return;
            auto& layer = layers.at(page * 6 + i);
            layer.visible = !layer.visible;
            vectorsDirty = true;
        } else if (tab == 2) {
            if (i != 5)
                pendingDelete.clear();
            switch (i) {
            case 0:
                select(Tool::Pin);
                break;
            case 1:
                if (tool == Tool::Path)
                    save();
                else
                    select(Tool::Path);
                break;
            case 2:
                kind = (kind + 1) % std::size(types);
                break;
            case 3:
                if (fieldEligible && hasMR && hasStage && table() && ready())
                    select(Tool::MarkA);
                break;
            case 4:
                select(tool == Tool::Point ? Tool::Look : Tool::Point);
                break;
            case 5: {
                auto mark = removable();
                if (!mark)
                    return;
                auto id = mark->at("id").get<string>();
                if (pendingDelete == id) {
                    issue({{"op", "delete"}, {"id", id}});
                    pendingDelete.clear();
                } else
                    pendingDelete = id;
                break;
            }
            }
        } else {
            if (i == 0)
                issue({{"op", state.value("connected", false)       ? "logout"
                              : state.value("pairCode", "").empty() ? "pair"
                                                                    : "cancel"}});
            else if (i == 1)
                issue({{"op", "refresh"}});
            else if (i == 2)
                issue({{"op", "demo"}});
            else if (size_t(page * 3 + i - 3) < projects.size())
                issue({{"op", "open"}, {"id", projects.at(page * 3 + i - 3).at("id")}});
        }
    }
    Json pins = Json::array(), projects = Json::array();
    void menu() {
        string note, sub;
        auto cells = Json::array();
        auto cell = [&](string label, bool on = false, bool enabled = true, uint32_t color = 0) {
            cells.push_back(
                {{"text", label}, {"on", on && enabled}, {"enabled", enabled}, {"color", color}});
        };
        if (tab == 0 && page == 1 && table()) {
            cell("Zoom out");
            cell("Zoom in");
            cell("Turn left");
            cell("Turn right");
            cell("Lower table");
            cell("Raise table");
            note = "Table placement · 2 / 2";
            sub = useHands ? "Pinch little finger to recenter" : "Y · recenter in front of you";
        } else if (tab == 0) {
            cell("MR tabletop", mode == Mode::Table, hasMR && ready());
            cell("VR studio", mode == Mode::Studio, ready());
            cell("Walk here in VR", mode == Mode::Walk, ready());
            cell("Field · review A + B", mode == Mode::Field, canAlign());
            cell("Aerial", aerial && mode != Mode::Field, image && mode != Mode::Field);
            cell("Relief   ×" + to_string(int(placement.exaggeration)), false, table());
            note = table() ? "Left stick · pan     Right · turn and zoom" : "Y · return to the tabletop";
            if (useHands)
                note = "Index selects · Little finger resets";
            sub = !fieldEligible ? terrainNote
                  : !hasMR       ? "Passthrough unavailable · VR only"
                  : !hasStage    ? "Floor tracking unavailable · field disabled"
                  : !canAlign()  ? "Choose two known survey points in Edit first"
                                 : "Field needs two known marks and tracked floor";
        } else if (tab == 1) {
            for (size_t i = page * 6; i < layers.size() && i < size_t(page * 6 + 6); i++) {
                auto& l = layers[i];
                cell(l.title, l.visible, true, l.color);
            }
            note = "Overlays   " + to_string(page + 1) + " / " + to_string(pages());
            sub = "Each switch affects your view only";
        } else if (tab == 2) {
            cell("Place a pin", tool == Tool::Pin, writable());
            cell(tool == Tool::Path ? "Save path" : "Sketch path", tool == Tool::Path,
                 writable() && (tool != Tool::Path || draft.size() > 1));
            cell("Label · " + string(types[kind]), false, writable(), argb(colors[kind]));
            cell("Set flags A + B", false, fieldEligible && hasMR && hasStage && table() && ready());
            cell(tool == Tool::Point ? "Stop pointing" : "Share pointer", tool == Tool::Point, shared());
            auto mark = removable();
            cell(pendingDelete.empty() ? "Delete latest" : "Confirm delete", false, mark != nullptr);
            note = !mark || pendingDelete.empty() ? state.value("status", "")
                                                  : "Remove " + mark->value("label", "mark") + " by " +
                                                        mark->value("author", "team") + "?";
            sub = useHands ? "Index adds a vertex · Middle menu · Ring undo"
                           : "Trigger adds a vertex · X saves · B undoes";
        } else {
            auto code = state.value("pairCode", "");
            bool connected = state.value("connected", false);
            cell(connected ? "Sign out" : code.empty() ? "Pair with phone" : "Cancel pairing");
            cell("Refresh list", false, connected);
            cell("Local demo", !shared());
            for (size_t i = page * 3; i < projects.size() && i < size_t(page * 3 + 3); i++) {
                auto& p = projects[i];
                cell(p.value("name", "Project"), p.at("id") == state["projectId"]);
            }
            if (!code.empty()) {
                note = "Enter code   " + code + "   on your phone";
                sub = state.value("pairURL", "");
            } else {
                note = state.value("status", "Starting…");
                sub = connected ? state.value("user", "") + "  ·  " + state.value("role", "") + "  ·  " +
                                      to_string(people.size()) + " others"
                                : "Open Landform on your phone to pair";
                if (connected && !shared())
                    sub = "Open a project to join and share your name";
            }
        }
        while (cells.size() < 6)
            cells.push_back(nullptr);
        hud = {{"mode", modeName()}, {"tab", tab},           {"title", title}, {"hover", hover},
               {"cells", cells},     {"pages", pages() > 1}, {"note", note},   {"sub", sub}};
    }
    void hint() {
        string info = modeName() + "   ·   " + title, help = "A   Menu      B   Cancel      Y   Recenter";
        if (!ready())
            info = state.value("status", "Loading terrain…");
        else if (aligning()) {
            info = mode == Mode::AlignA ? "Aim at A · base at tracked floor level"
                                        : "Aim at B · " + fieldDistance() + " · height inferred";
            help = "Stay still · Trigger sets flag · B cancels";
        } else if (tool == Tool::Teleport)
            info = "Aim & trigger to teleport   ·   Y   Table";
        else if (tool == Tool::MarkA || tool == Tool::MarkB)
            info = tool == Tool::MarkA ? "Choose flag A on the terrain"
                                       : "Choose flag B · at least 3 m from A";
        else if (tool == Tool::Pin)
            info = "Aim and trigger · " + string(types[kind]);
        else if (tool == Tool::Point)
            info = "Trigger to share a point · B stops";
        else if (tool == Tool::Path) {
            info = string(types[kind]) + "   ·   " + to_string(draft.size()) + " vertices";
            help = "Trigger adds a vertex · X saves · B undoes";
        } else if (mode == Mode::Field)
            info = "Field estimate only · keep tracking in view";
        if (useHands) {
            help = "Pinch  ·  Index select    Middle menu    Ring back";
            if (tool == Tool::Path)
                help = "Index add · Middle menu to save · Ring undo";
            if (tool == Tool::Pin)
                info = "Pinch index to place · " + string(types[kind]);
            if (tool == Tool::Point)
                info = "Index shares point · ring stops";
            if (tool == Tool::Teleport)
                info = "Index to teleport · Little finger for table";
            if (aligning())
                help = "Stay still · Index sets flag · Ring cancels";
        }
        if (tool == Tool::ConfirmFlags) {
            info = "Suggested A gold / B mint · " + fieldDistance();
            help = "Select terrain only if both real marks match";
        }
        if (noticeDuration > 0)
            info = notice;
        if (hud.value("hint", "") != info || hud.value("help", "") != help)
            hud = {{"hint", info}, {"help", help}};
    }

  public:
    bool hasMR, hasStage, image = false, aerial = true, vectorsDirty = true;
    int64_t sceneVersion = 0, version = 0;
    string title = "Landform";
    Terrain terrain;
    vector<Layer> layers;
    vector<Person> people;
    Placement placement;
    Lines dynamic;
    Json hud = Json::object();
    Quad menuQuad;
    vector<Json> outbox;
    explicit World(bool mr, bool stage)
        : mode(mr ? Mode::Table : Mode::Studio), hasMR(mr), hasStage(stage) {}
    bool passthrough() const { return mode == Mode::Table || aligning() || mode == Mode::Field; }
    bool showTerrain() const { return !aligning() && mode != Mode::Field && ready(); }
    bool showVectors() const { return !aligning() && ready(); }
    void reset() { needsReset = true; }
    void disableCamera() {
        hasMR = false;
        mode = Mode::Studio;
        reset();
        notify("Passthrough unavailable · VR studio");
    }
    void load(const Json& j) {
        vector<float> z;
        for (const auto& h : j.at("elevations"))
            z.push_back(h.is_number() ? h.get<float>() : NAN);
        terrain = {};
        terrain.build(z, j.at("cols"), j.at("rows"), j.at("width"), j.at("height"));
        sceneVersion = j.at("sceneVersion");
        title = j.at("title");
        fieldEligible = j.contains("fieldEligible") && j.at("fieldEligible") == true;
        terrainNote = j.contains("terrainNote") && j.at("terrainNote").is_string()
                          ? j.at("terrainNote").get<string>()
                          : "";
        if (terrainNote.empty())
            terrainNote = "Overview only · field placement unavailable";
        layers.clear();
        for (const auto& source : j.at("layers")) {
            Layer layer{source.at("title"), argb(source.value("color", "")),
                        source.value("visible", false)};
            float width = source.value("id", "") == "keylines"   ? 4.4f
                          : source.value("id", "") == "contours" ? 1.25f
                                                                 : 2.6f;
            for (const auto& path : source.at("paths")) {
                const auto& pts = path.at("points");
                size_t first = layer.lines.size();
                for (size_t i = 1; i < pts.size(); i++)
                    layer.lines.push_back(
                        {fromWire(pts[i - 1]), fromWire(pts[i]), rgb(layer.color), width});
                layer.paths.push_back(
                    {first, layer.lines.size(), layer.title + " · " + path.value("label", "")});
            }
            for (const auto& pin : source.at("pins")) {
                layer.markers.push_back(fromWire(pin.at("point")));
                layer.markerNames.push_back(layer.title + " · " + pin.value("label", ""));
            }
            layers.push_back(std::move(layer));
        }
        flagA.reset();
        flagB.reset();
        if (fieldEligible && j.contains("flags")) {
            flagA = fromWire(j.at("flags").at("a"));
            flagB = fromWire(j.at("flags").at("b"));
        }
        people.clear();
        pins.clear();
        page = 0;
        vectorsDirty = true;
        reset();
    }
    void snapshot(Json next) {
        version = next.at("version");
        state = std::move(next);
        projects = state.value("projects", Json::array());
        page = std::min(page, pages() - 1);
        people.clear();
        pins.clear();
        if (!ready()) {
            reset();
            return;
        }
        pins = state.at("pins");
        auto mark = removable();
        if (!mark || mark->value("id", "") != pendingDelete)
            pendingDelete.clear();
        for (const auto& peer : state.at("people")) {
            if (people.size() >= 12)
                break;
            Person p{peer.value("name", "Guest"), argb(peer.value("color", ""))};
            if (peer.contains("point") && peer.at("point").is_array() && peer.at("point").size() >= 3)
                p.point = fromWire(peer.at("point"));
            people.push_back(std::move(p));
        }
        if (!writable() && (tool == Tool::Pin || tool == Tool::Path))
            clearTool();
        if (notice.rfind("Saving", 0) == 0)
            notify(state.value("status", ""));
    }
    Quad display() const {
        if (menuOpen)
            return menuQuad;
        return {head + forward * 1.65f - up * 1.03f, cross(forward, up) * 1.1f,
                (up * .85f + forward * .53f) * .124f};
    }
    vector<Label> labels() const {
        vector<Label> list;
        if (!showVectors() || menuOpen)
            return list;
        int i = 0;
        for (const auto& p : people) {
            V center;
            if (p.point)
                center = placement.world(*p.point) + up * (table() ? .16f : 1.6f);
            else {
                if (!table())
                    continue;
                center = placement.anchor + up * .35f + cross(forward, up) * (.22f * ((i % 4) - 1.5f)) +
                         up * (i / 4 * .065f);
                i++;
            }
            auto dir = center - head;
            if (dot(dir, forward) < .08f)
                continue;
            float size = std::clamp(dir.length() * .18f, .125f, 3.f);
            list.push_back({p.name, p.color, {center, cross(dir.flat(), up) * size, up * (size * .22f)}});
        }
        return list;
    }
    void step(const Inputs& in, float dt) {
        head = in.head;
        if (in.ray)
            useHands = in.hands;
        if (in.forward.planar() > .04f)
            forward = in.forward.flat();
        if (needsReset || in.reset)
            recenter();
        dynamic.clear();
        noticeDuration -= dt;
        if (in.back) {
            if (menuOpen)
                panel();
            else if (aligning() || ((mode == Mode::Field || mode == Mode::Walk) &&
                                    (tool == Tool::Look || tool == Tool::Teleport)))
                recenter();
            else if (!draft.empty())
                draft.pop_back();
            else
                select(Tool::Look);
        }
        if (in.menu && !aligning()) {
            panel();
            page = std::min(page, pages() - 1);
            if (menuOpen && tool == Tool::Path) {
                tab = 2;
                page = 0;
            }
        }
        if (in.finish && tool == Tool::Path && draft.size() > 1)
            save();
        if (table() && !menuOpen) {
            auto axis = [](float s) { return std::abs(s) < .16f ? 0.f : s; };
            placement.yaw += axis(in.turn) * dt;
            placement.scale = std::clamp(placement.scale * std::exp(axis(in.zoom) * dt), .3f / terrain.span,
                                         7.5f / terrain.span);
            placement.anchor = placement.anchor +
                               (cross(forward, up) * axis(in.east) + forward * axis(in.north)) * dt * .58f;
        }
        hover = -1;
        if (in.ray) {
            auto ray = *in.ray;
            V end = ray.at(.82f);
            bool hit = false;
            if (menuOpen) {
                if (auto uv = menuQuad.target(ray)) {
                    hover = buttonAt(*uv);
                    end = ray.at(uv->z);
                    hit = true;
                    if (in.click) {
                        menu();
                        button(hover);
                    }
                }
            } else if (aligning()) {
                float y = mode == Mode::AlignA ? 0 : (flagB->y - flagA->y) * metres;
                if (auto p = ray.plane(y, 26.f)) {
                    end = *p;
                    hit = true;
                    if (in.click)
                        calibrate(*p);
                }
            } else if (ready()) {
                if (auto p = terrain.intersect(placement.local(ray))) {
                    end = placement.world(*p);
                    hit = true;
                    if (in.click)
                        choose(*p);
                    if (!draft.empty())
                        dynamic.push_back({placement.world(draft.back()), end, white, 2});
                }
            }
            dynamic.push_back({ray.start, end, hit ? aqua : white, 1.8f});
            V right = cross(forward, up) * (.005f * (end - ray.start).length());
            dynamic.push_back({end - right, end + right, hit ? gold : white, 7});
        }
        if (mode == Mode::AlignB)
            flag(dynamic, realA, gold, .3f);
        if (showVectors() && !menuOpen) {
            float size = table() ? .062f : .8f;
            if (flagA && (tool == Tool::ConfirmFlags || mode == Mode::Field))
                flag(dynamic, placement.world(*flagA), gold, size);
            if (flagB && (tool == Tool::ConfirmFlags || mode == Mode::Field))
                flag(dynamic, placement.world(*flagB), aqua, size);
            if (candidate)
                flag(dynamic, placement.world(*candidate), gold, size);
            for (auto& layer : layers)
                if (layer.visible && tool != Tool::ConfirmFlags)
                    for (auto p : layer.markers)
                        flag(dynamic, placement.world(p), rgb(layer.color), size);
            for (auto& pin : pins) {
                V color = rgb(argb(pin.value("color", "")));
                auto& pts = pin.at("points");
                if (!pts.empty())
                    flag(dynamic, placement.world(fromWire(pts[0])), color, size);
                for (size_t j = 1; j < pts.size(); j++)
                    dynamic.push_back({placement.world(fromWire(pts[j - 1])),
                                       placement.world(fromWire(pts[j])), color, 4});
            }
            for (size_t n = 0; n < draft.size(); n++) {
                V p = placement.world(draft[n]);
                flag(dynamic, p, gold, size);
                if (n)
                    dynamic.push_back({placement.world(draft[n - 1]), p, gold, 4});
            }
            for (const auto& peer : people)
                if (peer.point)
                    flag(dynamic, placement.world(*peer.point), rgb(peer.color), table() ? .14f : 1.55f);
        }
        if (menuOpen)
            menu();
        else
            hint();
    }
};
} // namespace land

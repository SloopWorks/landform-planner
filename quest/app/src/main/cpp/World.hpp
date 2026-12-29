#pragma once
#include "PanelLayout.hpp"
#include "CoverModel.hpp"
#include "Inspection.hpp"
#include "FlowModel.hpp"
#include "FieldGuide.hpp"
#include "LiveTable.hpp"
#include "MarkGeometry.hpp"
#include "SiteModel.hpp"
#include <nlohmann/json.hpp>
#include <string>
#include <cstdint>
#include <utility>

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
inline uint32_t swatchColor(V base) {
    auto channel = [](float v) { return uint32_t(std::lround(v * 255)); };
    return 0xff000000u | channel(base.x) << 16 | channel(base.y) << 8 | channel(base.z);
}
inline V rgb(uint32_t c) {
    return V{float((c >> 16) & 255), float((c >> 8) & 255), float(c & 255)} * (1.f / 255.f);
}
constexpr V gold{1, .8f, .28f}, aqua{.48f, 1, .85f}, white{1, 1, 1};
using Lines = vector<Segment>;
inline void flag(Lines& dst, V p, V color, float size) {
    V top = p + up * size;
    dst.push_back({p, top, color, 3});
    dst.push_back({top, top + V{size * .46f, -size * .13f, 0}, color, 7});
    dst.push_back({top, top + V{0, -size * .13f, size * .46f}, color, 7});
}
// Draw at the real intersection in both eyes, with a dark rim that remains
// visible over a gold button or bright imagery.
inline void cursor(Lines& lines, V center, V right, V top, float radius, V tint) {
    V a = center + right * radius;
    for (int i = 1; i <= 16; ++i) {
        float angle = i * pi / 8.f;
        V b = center + (right * std::cos(angle) + top * std::sin(angle)) * radius;
        lines.push_back({a, b, {.01f, .04f, .05f}, 6});
        lines.push_back({a, b, tint, 3});
        a = b;
    }
}
struct Layer {
    string title;
    uint32_t color;
    bool visible;
    Lines lines;
    struct Marker {
        V point;
        uint32_t color;
        string name;
    };
    vector<Marker> markers;
    vector<Swatch> legend;
    // Ranges avoid a copy of the feature name on every small line segment.
    struct Path {
        size_t begin, end;
        string name;
    };
    vector<Path> paths;
    string id, note;
    bool initial{};
};
struct Person {
    string name;
    uint32_t color;
    optional<V> point;
    vector<V> preview;
};
struct Label {
    string text;
    uint32_t color;
    Quad surface;
    optional<V> leader;
};
enum class Mode { Table, Studio, Walk, AlignA, AlignB, Field };
enum class Tool { Look, Pin, Path, Teleport, MarkA, MarkB, ConfirmFlags, Point, Runoff };
class World {
    static constexpr const char* types[] = {"Site note", "Water", "Planting", "Access", "Erosion"};
    static constexpr const char* colors[] = {"#ffd15a", "#54d9ff", "#8cf8b6", "#eceaf5", "#ffa278"};
    static constexpr const char* quickNotes[] = {"", "Check after rain", "Verify in the field",
                                                 "Discuss with team", "Measure before work"};
    size_t quickNote = 0;
    ProjectLayers projectLayers;
    LiveTable live;
    MarkGeometry markGeometry;
    Sketch sketch = Sketch::Path;
    vector<V> outline;
    vector<std::pair<V, V>> draftLines;
    struct MarkDisplay {
        V color;
        optional<V> flag;
        bool path{};
    };
    int kind = 0, tab = View, page = 0, hover = -1;
    vector<LayerPage> groups;
    vector<Reading> readings;
    optional<Placement> priorTable;
    Mode priorMode = Mode::Table;
    string voiceNote;
    InspectionCoverage coverage;
    InspectionIndex studyFeatures, annotations;
    vector<MarkDisplay> marks;
    optional<Lines> pendingPaths;
    optional<MapHit> aimed, selection;
    size_t inspectionCount = 1;
    bool voiceAvailable = false, speechPending = false;
    int dockHover = -1, lastLayer = -1;
    int legendHover = -1, pinnedPage = 0;
    bool legendDirty = true;
    vector<std::pair<size_t, size_t>> visibleSymbols;
    vector<Swatch> contextSymbols;
    optional<Placement> studyPlacement;
    Mode studyMode = Mode::Table;
    string siteStatus;
    int profilePage = -1;
    string pendingDelete, notice, terrainNote;
    bool fieldEligible = false, proposedGrade = false;
    float noticeDuration = 0;
    vector<V> draft;
    optional<V> flagA, flagB, candidate;
    V realA;
    Json state = Json::object();
    V forward{0, 0, -1}, head;
    bool needsReset = true, menuOpen = false, useHands = false, headAim = false;
    int activePointer = RightHand;
    TabletopGesture tabletopGesture;
    optional<V> inspectOnRelease;
    int inspectionHand = RightHand;
    Panels panels;
    Mode mode;
    Tool tool = Tool::Look;
    bool table() const { return mode == Mode::Table || mode == Mode::Studio; }
    PanelMode panelMode() const {
        if (!menuOpen)
            return PanelMode::Strip;
        // Head aim is panel-only. A live editing or placement tool should
        // never act on the map while the user is reading a record.
        // Private captures use a smaller tab set inside View. Let users
        // reposition that tabletop too, while leaving survey picking off.
        const bool details = tab == Details || (site && table() && tab == View && page == siteDetails());
        if (details && tool == Tool::Look && !headAim && !aligning())
            return PanelMode::Inspector;
        return PanelMode::Modal;
    }
    bool aligning() const { return mode == Mode::AlignA || mode == Mode::AlignB; }
    bool writable() const {
        auto role = state.value("role", "");
        return ready() && (role == "owner" || role == "editor" || role == "demo");
    }
    bool shared() const { return !state.value("projectId", "").empty(); }
    bool marking() const { return tool == Tool::Path || tool == Tool::Pin; }
    bool targetVisible() const {
        // Starting an edit releases Follow. Its destination must remain visible after that.
        const auto& target = projectLayers.target();
        const auto& saved = live.localHidden;
        return target.visible && (!saved || std::find(saved->begin(), saved->end(), target.id) == saved->end());
    }
    bool canMark() const { return writable() && targetVisible(); }
    bool selectedRecord() const {
        return selection && page >= 1 && size_t(page) <= inspectionCount;
    }
    // Only a temporary request key and an ordinal travel to the Android picker.
    // The room resolves the current project, mark version and uploaded file.
    string photoKey, photoStatus;
    int photoIndex = 0;
    uint64_t nextPhoto = 0;
    const Json* selectedMark() const {
        if (!menuOpen || tab != Details || !selectedRecord() || tool != Tool::Look ||
            selection->feature.kind != MapFeature::Annotation)
            return nullptr;
        const auto& mark = pins.at(selection->feature.record);
        return projectLayers.visible(mark) ? &mark : nullptr;
    }
    int photoCount() const {
        auto mark = selectedMark();
        return mark && shared() ? std::clamp(mark->value("photos", 0), 0, 3) : 0;
    }
    void closePhoto() {
        if (photoKey.empty())
            return;
        issue({{"op", "closePhoto"}, {"key", photoKey}});
        photoKey.clear();
        photoStatus.clear();
    }
    void openPhoto(int index) {
        if (index < 0 || index >= photoCount())
            return;
        const auto& mark = *selectedMark();
        photoKey = to_string(sceneVersion) + "-" + to_string(++nextPhoto);
        photoIndex = index;
        photoStatus = "loading";
        issue({{"op", "photo"}, {"key", photoKey}, {"index", index}, {"id", mark.at("id")},
               {"version", mark.at("version")}, {"role", state.at("role")},
               {"photoVisit", state.value("photoVisit", int64_t{})}});
    }
    static string resources(const Json& pin) {
        string result;
        if (!pin.contains("attachments"))
            return result;
        const auto& files = pin.at("attachments");
        for (const auto& kind : {"image", "video", "link"}) {
            auto count = std::count(files.begin(), files.end(), kind);
            if (count == 0)
                continue;
            if (!result.empty())
                result += " · ";
            result += to_string(count) + " " + (string(kind) == "image" ? "photo" : kind) +
                      (count == 1 ? "" : "s");
        }
        return result;
    }
    bool ready() const {
        return sceneVersion > 0 && sceneVersion == state.value("sceneVersion", int64_t{0}) &&
               !terrain.indices.empty();
    }
    float span() const { return site ? site->span : terrain.span; }
    bool localDemo() const {
        return ready() && !shared() && state.value("role", "") == "demo" &&
               state.value("pairCode", "").empty();
    }
    bool siteAllowed() const { return !site && localDemo() && table() && tool == Tool::Look; }
    bool sitePageOpen() const { return menuOpen && tab == View && page == sitePage && siteAllowed(); }
    void cancelSiteRequest() {
        requestSite = siteBusy = false;
        siteStatus.clear();
    }
    int siteDetails() const { return table() ? sitePage : 1; }
    static string distanceLabel(float distanceMetres) {
        const long dm = std::lround(distanceMetres * 10);
        return to_string(dm / 10) + "." + to_string(dm % 10) + " m";
    }
    string fieldDistance() const { return distanceLabel((*flagB - *flagA).planar() * metres); }
    bool canAlign() const {
        return fieldEligible && hasMR && hasStage && ready() && flagA && flagB &&
               (*flagB - *flagA).planar() * metres >= 3;
    }
    string modeName() const {
        if (site)
            return !table() ? "VR CAMERA" : mode == Mode::Table ? "AR TABLE" : "VR TABLE";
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
    bool liveTable() const {
        return shared() && ready() && table() && !site && tool != Tool::ConfirmFlags &&
               tool != Tool::MarkA && tool != Tool::MarkB && tool != Tool::Teleport;
    }
    void applyVisibility(const vector<string>& hidden) {
        if (!projectLayers.applyHidden(hidden))
            return;
        legendDirty = true;
        indexAnnotations();
        aimed.reset();
        if (selection && selection->feature.kind == MapFeature::Annotation &&
            !projectLayers.visible(pins.at(selection->feature.record)))
            clearInspection();
    }
    void stopMatching() {
        if (live.localHidden) {
            applyVisibility(*live.localHidden);
            live.localHidden.reset();
        }
    }
    void independent() {
        stopMatching();
        live.following = false;
    }
    void stopPresenting() {
        if (live.presenting()) {
            issue(live.command("stop"));
            live.stopping = true;
        }
    }
    void teamAction(int i) {
        switch (i) {
        case 0:
            if (live.presenting())
                stopPresenting();
            else if (live.following)
                independent();
            else if (live.presenter.empty())
                issue(live.command("present"));
            else
                live.following = true;
            break;
        case 1:
            if (live.localHidden)
                stopMatching();
            else if (live.following && !marking()) {
                live.localHidden = projectLayers.hidden();
                if (live.target)
                    applyVisibility(live.target->hidden);
            }
            break;
        case 2:
            if (selection) {
                // Restoring local layers can clear the selected mark.
                const V focus = selection->nearest;
                independent();
                placement.origin.x = focus.x;
                placement.origin.z = focus.z;
                if (auto ground = terrain.ground(placement.origin.x, placement.origin.z))
                    placement.origin.y = ground->y;
                panel();
            }
            break;
        case 3:
            select(tool == Tool::Point ? Tool::Look : Tool::Point);
            break;
        case 4:
            live.preview = !live.preview;
            live.wait = 0;
            break;
        case 5:
            section(Team, 1);
            break;
        }
    }
    void readLive(const Json& data) {
        const auto oldSelf = live.self;
        live.update(data.value("live", Json::object()));
        if (oldSelf != live.self && tool == Tool::Point)
            tool = Tool::Look;
        if (!writable())
            live.preview = false;
        if (!live.following)
            stopMatching();
        else if (live.localHidden && live.target)
            applyVisibility(live.target->hidden);
        auto previous = std::move(people);
        people.clear();
        for (const auto& peer : data.at("people")) {
            if (people.size() >= 12)
                break;
            Person p{peer.value("name", "Guest"), argb(peer.value("color", ""))};
            if (peer.contains("point") && peer.at("point").is_array() && peer.at("point").size() >= 3) {
                auto point = fromWire(peer.at("point"));
                if (!live.connected())
                    p.point = point;
                else if (markGeometry.inside(point))
                    p.point = terrain.ground(point.x, point.z);
            }
            if (peer.contains("sketch")) {
                const auto& path = peer.at("sketch");
                for (const auto& pt : path) {
                    auto v = fromWire(pt);
                    if (auto ground = terrain.ground(v.x, v.z); ground && markGeometry.inside(v)) {
                        if (!p.preview.empty() && !markGeometry.edge(p.preview.back(), *ground, coverage)) {
                            p.preview.clear();
                            break;
                        }
                        p.preview.push_back(*ground);
                    } else {
                        p.preview.clear();
                        break;
                    }
                }
            }
            size_t i = people.size();
            if (i >= previous.size() || previous[i].color != p.color || previous[i].name != p.name ||
                previous[i].point.has_value() != p.point.has_value())
                legendDirty = true;
            people.push_back(std::move(p));
        }
        if (previous.size() != people.size())
            legendDirty = true;
    }
    void liveMotion(float dt, optional<V> aim) {
        if (!live.connected())
            return;
        if (!liveTable()) {
            independent();
            stopPresenting();
            live.preview = false;
            if (tool == Tool::Point)
                clearTool();
        }
        live.wait -= dt;
        live.keepSketch -= dt;
        if (live.wait > 0)
            return;
        live.wait = .05f;
        if (tool == Tool::Point) {
            Json point = aim && markGeometry.inside(*aim) ? onWire(*aim) : Json{};
            if (live.resendPoint || point != live.lastPoint) {
                issue({{"op", "cursor"}, {"point", point}, {"self", live.self}});
                live.lastPoint = point;
                live.resendPoint = false;
            }
        }
        Json motion;
        if (live.presenting()) {
            auto view = live.view(placement, terrain, projectLayers);
            if (view != live.lastView)
                motion["view"] = live.lastView = view;
        }
        Json stroke;
        if (live.preview && tool == Tool::Path && writable() && aim && !draft.empty()) {
            // Keep a contiguous tail, never bridge a gap when decimating a long draft.
            const auto& points = sketch == Sketch::Path ? draft : outline;
            bool tip = sketch == Sketch::Path && markGeometry.inside(*aim) &&
                       markGeometry.edge(draft.back(), *aim, coverage);
            size_t limit = tip ? 31 : 32;
            for (size_t i = points.size() > limit ? points.size() - limit : 0; i < points.size(); ++i)
                stroke.push_back(onWire(points[i]));
            if (tip)
                stroke.push_back(onWire(*aim));
        }
        if (stroke != live.lastSketch || (!stroke.is_null() && live.keepSketch <= 0)) {
            motion["sketch"] = live.lastSketch = stroke;
            live.keepSketch = 2;
        }
        if (!motion.is_null()) {
            motion.update(live.command("motion"));
            issue(std::move(motion));
        }
    }
    void notify(string s) {
        notice = std::move(s);
        noticeDuration = 3;
    }
    void clearTool() {
        legendDirty = true;
        if (tool == Tool::Point && shared()) {
            issue({{"op", "cursor"}, {"self", live.self}});
            live.lastPoint = nullptr;
        }
        if (!live.lastSketch.is_null()) {
            auto end = live.command("motion");
            end["sketch"] = nullptr;
            issue(std::move(end));
            live.lastSketch = nullptr;
        }
        tool = Tool::Look;
        pendingDelete.clear();
        draft.clear();
        sketch = Sketch::Path;
        outline.clear();
        draftLines.clear();
        candidate.reset();
    }
    void select(Tool t) {
        if (t == Tool::Pin || t == Tool::Path)
            independent();
        clearTool();
        tool = t;
        menuOpen = false;
        noticeDuration = 0;
    }
    void recenter() {
        independent();
        tabletopGesture.stop();
        inspectOnRelease.reset();
        if (tool != Tool::Path)
            clearTool();
        priorTable.reset();
        if (tab == LegendView)
            section(Layers);
        if (tab == Guide) {
            guideDismissed = true;
            tab = View;
        }
        page = 0;
        if (!table() || (!hasMR && mode == Mode::Table))
            mode = hasMR ? Mode::Table : Mode::Studio;
        // At eye height in LOCAL space we know no floor. STAGE permits a
        // lower bound for seated users without changing field calibration.
        const float drop = hasStage ? std::clamp(head.y - .25f, 0.f, .90f) : .90f;
        placement = {site ? V{} : terrain.center, head + forward * 1.2f - up * drop, 1.35f / span(),
                     std::atan2(forward.x, -forward.z), site ? 1.f : 2.f};
        live.north = placement.yaw;
        menuOpen = false;
        needsReset = false;
        centerPanels();
    }
    void centerPanels() {
        panels.center(head, forward);
        hover = dockHover = -1;
    }
    void section(int destination, int start = 0) {
        if (tab == Guide && destination != Guide)
            guideDismissed = true;
        if (tab == LegendView) {
            visibleSymbols.clear();
            contextSymbols.clear();
        }
        tab = destination;
        if (tab == LegendView)
            indexVisible();
        page = std::clamp(start, 0, pages() - 1);
        pendingDelete.clear();
    }
    void panel() {
        if (menuOpen && tab == Guide)
            section(View);
        if (menuOpen && tab == LegendView)
            section(Layers);
        menuOpen = !menuOpen;
        pendingDelete.clear();
        headAim = false;
        panels.cancel();
        hover = dockHover = -1;
    }
    void inspectPanel(int target) {
        if (!menuOpen)
            panel();
        section(Details, target);
    }
    void switchTable(bool ar) {
        if (!table() || (ar && !hasMR))
            return;
        mode = ar ? Mode::Table : Mode::Studio;
    }
    void returnToTable() {
        if (mode != Mode::Walk || !priorTable) {
            recenter();
            return;
        }
        mode = priorMode == Mode::Table && !hasMR ? Mode::Studio : priorMode;
        placement = *priorTable;
        priorTable.reset();
        select(Tool::Look);
        page = tab == Layers && flow.pick && showFlow() ? flowPage : 0;
    }
    void cameraStop(int delta) {
        if (table()) {
            priorMode = mode;
            priorTable = placement;
        }
        placement = site->stop(head, forward, delta);
        mode = Mode::Walk;
        section(View);
        panel();
    }
    void siteButton(int i) {
        if (page == siteDetails()) {
            if (site->gaussian && i < 4) {
                if (i == 0 && !site->pointsRequired)
                    site->pointsOnly = !site->pointsOnly;
                else if (i == 1)
                    cameraStop(site->start - site->camera);
                else if (i >= 2)
                    cameraStop(i == 2 ? -site->skip() : site->skip());
            } else if (i == 4)
                section(View);
            else if (i == 5)
                closeSite();
        } else if (i < 2) {
            if (!table())
                returnToTable();
            switchTable(i == 0);
            if (menuOpen)
                panel();
        } else if (i < 4) {
            cameraStop(i == 2 ? -1 : table() ? 0 : 1);
        } else if (i == 4)
            recenter();
        else
            closeSite();
    }
    void closeSite() {
        site.reset();
        priorTable.reset();
        mode = hasMR ? studyMode : Mode::Studio;
        tabletopGesture.stop();
        section(View);
        if (studyPlacement)
            placement = *studyPlacement;
        else
            recenter();
        studyPlacement.reset();
        if (menuOpen)
            panel();
        notify("Site model closed · Local demo");
    }
    void save() {
        if (!canMark() || draft.empty() || (tool == Tool::Path && draft.size() < 2))
            return;
        auto points = Json::array();
        for (V p : sketch == Sketch::Path ? draft : outline)
            points.push_back(onWire(p));
        Json command{{"op", tool == Tool::Pin ? "pin" : "line"},
                     {"label", types[kind]},
                     {"color", colors[kind]},
                     {"points", std::move(points)}};
        if (!projectLayers.target().id.empty())
            command["layerId"] = projectLayers.target().id;
        if (quickNote)
            command["note"] = quickNotes[quickNote];
        quickNote = 0;
        issue(std::move(command));
        select(Tool::Look);
        notify("Saving · " + string(types[kind]));
    }
    void indexFeatures(int cols, int rows) {
        coverage.build(terrain, cols, rows);
        studyFeatures.clear();
        for (size_t layer = 0; layer < layers.size(); ++layer) {
            const auto& l = layers[layer];
            if (int(layer) == flow.layer) {
                // Only draped, drawable intervals can yield a station. The
                // original transport path may cross a gap or exceed the budget.
                for (const auto& s : flow.strips)
                    studyFeatures.add({MapFeature::Reach, layer, size_t(s.reach)}, s.start, s.end);
            } else {
                for (size_t i = 0; i < l.paths.size(); ++i) {
                    auto& path = l.paths[i];
                    for (size_t j = path.begin; j < path.end; ++j) {
                        const auto& line = l.lines[j];
                        studyFeatures.add({MapFeature::Path, layer, i}, line.start, line.end);
                    }
                }
            }
            for (size_t i = 0; i < l.markers.size(); ++i)
                studyFeatures.add({MapFeature::Marker, layer, i}, l.markers[i].point);
        }
    }

    // Convert once when annotations change. The renderer and picker share
    // typed segments, including the start flag of each saved path.
    void indexAnnotations() {
        annotations.clear();
        marks.clear();
        auto& paths = pendingPaths.emplace();
        size_t budget = MarkGeometry::detailBudget;
        for (size_t i = 0; i < pins.size(); ++i) {
            const auto& pin = pins[i];
            auto& display = marks.emplace_back(MarkDisplay{rgb(argb(pin.value("color", "")))});
            const auto& pts = pin.at("points");
            if (pts.empty() || !projectLayers.visible(pin))
                continue;
            const MapFeature mark{MapFeature::Annotation, 0, i};
            V last = fromWire(pts[0]);
            if (auto at = terrain.ground(last.x, last.z)) {
                annotations.add(mark, *at);
                display.flag = *at;
            }
            for (size_t j = 1; j < pts.size(); ++j) {
                V next = fromWire(pts[j]);
                markGeometry.drape(last, next, terrain, coverage, budget, [&](V a, V b) {
                    annotations.add(mark, a, b);
                    paths.push_back({a, b, display.color, 4});
                    display.path = true;
                });
                last = next;
            }
        }
    }

    void cacheDraft() {
        draftLines.clear();
        if (draft.size() < 2)
            return;
        const auto& points = sketch == Sketch::Path ? draft : outline;
        size_t budget = MarkGeometry::detailBudget;
        for (size_t i = 1; i < points.size(); ++i)
            markGeometry.drape(points[i - 1], points[i], terrain, coverage, budget,
                               [&](V a, V b) { draftLines.emplace_back(a, b); });
    }
    void preview(V end) {
        size_t budget = MarkGeometry::detailBudget;
        auto draw = [&](V a, V b) {
            dynamic.push_back({placement.world(a), placement.world(b), white, 4});
        };
        if (sketch == Sketch::Path) {
            if (markGeometry.inside(end) && markGeometry.edge(draft.back(), end, coverage))
                markGeometry.drape(draft.back(), end, terrain, coverage, budget, draw);
        } else if (draft.size() == 1 &&
                   markGeometry.outline(sketch, draft.front(), end, terrain, coverage, outline)) {
            for (size_t i = 1; i < outline.size(); ++i)
                markGeometry.drape(outline[i - 1], outline[i], terrain, coverage, budget, draw);
        }
    }

    MapHit inspect(V sample) const {
        MapHit hit(sample, table() ? .024f / placement.scale : 2.2f);
        // A shared mark that exactly covers a study feature is drawn last.
        annotations.nearest(hit, coverage, [](MapFeature) { return true; });
        studyFeatures.nearest(hit, coverage, [&](MapFeature f) { return layers[f.layer].visible; });
        return hit;
    }

    string featureName(MapFeature feature) const {
        const size_t i = feature.record;
        switch (feature.kind) {
        case MapFeature::Reach:
            return flow.reaches[i].label;
        case MapFeature::Marker:
            return layers[feature.layer].markers[i].name;
        case MapFeature::Path:
            return layers[feature.layer].paths[i].name;
        case MapFeature::Annotation:
            return (pins[i].at("points").size() > 1 ? "Path · " : "Pin · ") +
                   pins[i].value("label", "Mark");
        default:
            return "Terrain";
        }
    }

    void beginInspectionFrame() { aimed.reset(); }
    void aimInspection(V sample) {
        if (tool == Tool::Look)
            aimed = inspect(sample);
    }
    void drawInspection() {
        if (panelMode() == PanelMode::Modal || !showVectors() || tool != Tool::Look || holdingTable() ||
            panels.adjusting())
            return;
        // Selection survives closing Details. A new aim takes precedence so
        // the map only carries one emphasis stroke at a time.
        const auto& hit = aimed ? aimed : selection;
        if (!hit)
            return;
        const auto& f = hit->feature;
        if (f.kind != MapFeature::Ground && f.kind != MapFeature::Annotation && !layers[f.layer].visible)
            return;
        const V tint = aimed ? gold : aqua;
        const auto& index = f.kind == MapFeature::Annotation ? annotations : studyFeatures;
        if (f.kind == MapFeature::Path || f.kind == MapFeature::Annotation) {
            index.trace(*hit, coverage, [&](V a, V b) {
                a = placement.world(a);
                b = placement.world(b);
                dynamic.push_back({a, b, {.01f, .04f, .05f}, 9});
                dynamic.push_back({a, b, tint, 5});
            });
        }
        const V point = placement.world(hit->nearest);
        const V direction = point - head;
        const V right = cross(direction.planar() > .001f ? direction.flat() : forward, up);
        const float radius = f.kind == MapFeature::Ground ? .009f : .014f;
        cursor(dynamic, point, right, cross(right, direction).unit(), direction.length() * radius, tint);
    }

    // Reserve the second Details page for the latest inspection. Keep its
    // additional pages together without changing any saved layer records.
    static Reading inspectionPrompt() {
        return {"Inspect the terrain", "Aim at the ground, a line or a flag. Pinch your index finger or "
                                       "press a trigger to read the highlighted feature here."};
    }
    void replaceInspection(vector<Reading> cards) {
        if (profilePage >= 0)
            profilePage += int(cards.size()) - int(inspectionCount);
        readings.erase(readings.begin() + 1, readings.begin() + 1 + inspectionCount);
        inspectionCount = cards.size();
        readings.insert(readings.begin() + 1, cards.begin(), cards.end());
    }
    void showInspection(V sample) {
        closePhoto();
        selection = aimed && (aimed->sample - sample).length() < .0001f ? *aimed : inspect(sample);
        const auto& f = selection->feature;
        if (f.kind == MapFeature::Reach) {
            const bool picked = showFlow() && profilePage >= 0 &&
                flow.select(selection->nearest, .01f, coverage, int(f.record));
            selection.reset(); // The runoff shader owns its highlight and clear action.
            if (picked) {
                // A previous mark's pages may include a note and author.
                // Remove them now that the profile replaces the selection.
                replaceInspection({inspectionPrompt()});
                inspectPanel(profilePage);
            }
            return;
        }
        const string name = featureName(f);
        auto feet = [](double value) { return to_string(std::lround(value)) + " ft"; };
        // The highlighted feature can be slightly off the ray. Sample the
        // terrain under its ring once on select. A line's own height can
        // differ from the mesh, especially where a path crosses a slope.
        const V point = selection->nearest;
        auto ground = f.kind == MapFeature::Ground
                          ? optional<V>{sample}
                          : terrain.intersect({{point.x, terrain.highest + 1, point.z}, {0, -1, 0}});
        const string elevation = proposedGrade ? "Proposed elevation " : "Ground elevation ";
        string location = elevation + (ground ? feet(ground->y) : "unavailable") + "\n" + feet(point.x) +
                          " east, " + feet(point.z) + " south from grid NW.";
        string metadata;
        if (f.kind == MapFeature::Annotation) {
            const auto& pin = pins[f.record];
            const auto count = pin.at("points").size();
            location += shared() ? "\nShared mark" : "\nLocal mark";
            if (count > 1)
                location += " · " + to_string(count) + " vertices";
            const string author = pin.value("author", "");
            if (!author.empty())
                metadata = "Marked by " + author;
        } else if (f.kind != MapFeature::Ground) {
            const auto& layer = layers[f.layer];
            if (f.kind == MapFeature::Path) {
                const auto& path = layer.paths[f.record];
                location += "\nOverlay path · " + to_string(path.end - path.begin + 1) + " vertices";
            } else
                location += "\nOverlay point";
            metadata = layer.note.empty() ? "No source note was included with this overlay." : layer.note;
        }
        vector<Reading> cards{{name, location}};
        // The title is one line. Keep a long label readable in full.
        if (name.size() > 40)
            paragraphs(cards, "Feature label", name);
        const auto& index = f.kind == MapFeature::Annotation ? annotations : studyFeatures;
        if (auto line = index.measure(*selection))
            cards.push_back({f.kind == MapFeature::Annotation ? "Displayed line" : "Saved line",
                             "Horizontal length " + feet(line->length) + "\nVertex elevations " +
                                 feet(line->low) + " – " + feet(line->high) + "\nRelief along line " +
                                 feet(line->high - line->low)});
        if (!metadata.empty())
            paragraphs(cards, f.kind == MapFeature::Annotation ? "Mark details" : "Layer notes", metadata);
        if (f.kind == MapFeature::Annotation) {
            const auto& pin = pins[f.record];
            if (shared())
                if (auto layer = projectLayers.layer(pin))
                    paragraphs(cards, "Project layer",
                               layer->name +
                                   (layer->author.empty() ? "" : "\nCreated by " + layer->author));
            auto notes = notePages(pin.value("note", ""), name);
            if (!notes.empty()) {
                // Keep the measurement, including a proposed grade warning, one page away.
                cards.front().title = "Location";
                cards.insert(cards.begin(), notes.begin(), notes.end());
            }
            auto files = resources(pin);
            if (!files.empty())
                paragraphs(cards, "Resources", files + "\nOpen this mark in Edit on the web.");
        }
        paragraphs(cards, "Terrain source", terrainNote);
        replaceInspection(std::move(cards));
        inspectPanel(1);
    }
    void refreshAnnotations(const Json& next, bool catalogChanged = false) {
        if (!catalogChanged && pins == next)
            return;
        auto previous = std::move(pins);
        pins = next;
        indexAnnotations();
        aimed.reset();
        if (!selection || selection->feature.kind != MapFeature::Annotation)
            return;
        // Room updates can reorder marks. Keep the selection only when its
        // actual saved record still matches, including author and permissions.
        auto updated = inspect(selection->sample);
        if (!catalogChanged && updated.feature.kind == MapFeature::Annotation &&
            previous.at(selection->feature.record) == pins.at(updated.feature.record)) {
            selection = updated;
            return;
        }
        clearInspection();
    }
    void clearInspection() {
        closePhoto();
        selection.reset();
        if (tab == Details && page > 0)
            page = size_t(page) <= inspectionCount ? 1 : page - int(inspectionCount) + 1;
        replaceInspection({inspectionPrompt()});
    }
    void walk(V p, float yaw) {
        if (table()) {
            priorMode = mode;
            priorTable = placement;
        }
        V floor = head - up * 1.58f;
        if (hasStage && head.y > .45f)
            floor.y = 0;
        placement = {p, floor, metres, yaw};
        mode = Mode::Walk;
        page = 0;
    }
    string reachNote() const {
        const auto& reach = flow.reaches[flow.pick->reach];
        long delta = std::lround(reach.change);
        return to_string(std::lround(reach.length)) + " ft shown · ground " + (delta > 0 ? "+" : "") +
               to_string(delta) + " ft";
    }
    void choose(const V& p) {
        legendDirty = true;
        if (marking() && !markGeometry.inside(p)) {
            if (sketch != Sketch::Path && draft.size() > 1) {
                draft.resize(1);
                cacheDraft();
            }
            notify("Mark inside the property outline");
            return;
        }
        switch (tool) {
        case Tool::Teleport:
            walk(p, placement.yaw);
            break;
        case Tool::Runoff:
            if (showFlow() && flow.select(p, table() ? .022f / placement.scale : 2.2f, coverage)) {
                select(Tool::Look);
                section(Layers, flowPage);
                notify(flow.reaches[flow.pick->reach].label);
            } else
                notify("Missed · aim closer to a blue line");
            break;
        case Tool::Pin:
            draft = {p};
            save();
            break;
        case Tool::Path:
            if (sketch != Sketch::Path && !draft.empty()) {
                draft.resize(1);
                if (!markGeometry.outline(sketch, draft.front(), p, terrain, coverage, outline)) {
                    cacheDraft();
                    notify("Choose a smaller shape on covered ground");
                    break;
                }
                draft.push_back(p);
                cacheDraft();
                noticeDuration = 0;
                break;
            }
            if (!draft.empty() && !markGeometry.edge(draft.back(), p, coverage)) {
                notify("Keep the path inside covered ground");
                break;
            }
            if (draft.size() < 256) {
                draft.push_back(p);
                cacheDraft();
            }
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
            if (live.connected())
                break;
            issue({{"op", "cursor"}, {"point", onWire(p)}});
            notify("Pointer queued · B stops sharing");
            break;
        case Tool::Look:
            showInspection(p);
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
    // Rebuild only on scene changes, never on every OpenXR frame.
    void indexStudy() {
        groups.clear();
        profilePage = -1;
        string sources = terrainNote;
        for (const auto& l : layers) {
            if (l.id == "soil")
                sources +=
                    l.note.find("SSURGO") != string::npos ? " · NRCS SSURGO soils" : " · Mapped soils";
            if (l.id == "flow")
                sources += " · Modeled runoff";
            if (l.id == "wells")
                sources += " · Well records";
            if (l.id == "atlas-usgs3dhp")
                sources += " · USGS channels";
            if (l.id == "atlas-nwi")
                sources += " · NWI wetlands";
        }
        vector<Reading> summary;
        paragraphs(summary, "Survey and sources", sources + ". " + to_string(layers.size()) + " overlays.");
        readings = {summary.front(), inspectionPrompt()};
        inspectionCount = 1;
        readings.push_back({"3D landscape", cover.note.empty()
                                                ? "No 3D cover in this save. Load Landscape and save the "
                                                  "project again to include available survey models."
                                                : to_string(cover.treeCount) + " canopy clusters and " +
                                                      to_string(cover.buildingCount) + " buildings. " +
                                                      cover.note + ". Shapes are illustrative."});
        legendPages(readings, "3D landscape", modelKey(false));
        readings.insert(readings.end(), summary.begin() + 1, summary.end());
        const char* sections[] = {"Plan", "Water", "Soil & rock", "Context"};
        for (int c = 0; c < 4; c++) {
            int count = 0;
            for (size_t i = 0; i < layers.size(); ++i) {
                auto& layer = layers[i];
                if (category(layer.id) != c)
                    continue;
                if (count++ % 6 == 0)
                    groups.push_back({sections[c], {}});
                groups.back().rows.push_back(int(i));
                // One standard color is already keyed by the toggle. Add pages
                // for per-feature colors or a mixture of lines and points.
                if (layer.legend.size() > 1 ||
                    (!layer.legend.empty() && layer.legend.front().color != layer.color))
                    legendPages(readings, layer.title, layer.legend, int(i));
                string body =
                    layer.note.empty() ? "No source note was included with this overlay." : layer.note;
                if (layer.id == "flow") {
                    profilePage = int(readings.size());
                    readings.push_back({layer.title,
                                        "Select a visible runoff line to see the ground profile. Use Flow controls "
                                        "and Pick reach to target only runoff at crossings.",
                                        int(i)});
                }
                paragraphs(readings, layer.title, body, int(i));
                if (layer.id == "flow")
                    paragraphs(readings, "Read a reach",
                               "Max is upstream area along the saved reach. Its end may be clipped. "
                               "Ground can rise across a pit. Check crossings after rain.",
                               int(i));
                if (layer.id == "wells")
                    for (const auto& marker : layer.markers)
                        paragraphs(readings, "Well record", marker.name, int(i));
            }
        }
    }
    vector<Swatch> modelKey(bool visibleOnly) const {
        vector<Swatch> items;
        if (visibleOnly && !showTerrain())
            return items;
        if (cover.treeCount && (!visibleOnly || cover.treesVisible))
            items.push_back({swatchColor(cover.leaf), Symbol::Area, "Canopy clusters · illustrative shading"});
        if (!visibleOnly || cover.buildingsVisible) {
            if (cover.estimatedCount)
                items.push_back({swatchColor(cover.estimatedRoof), Symbol::Area, "Estimated roof height"});
            if (cover.buildingCount > cover.estimatedCount)
                items.push_back({swatchColor(cover.mappedRoof), Symbol::Area, "Mapped roof height"});
        }
        return items;
    }
    bool legendTab() const { return tab == LegendView || (tab == Layers && page == 0); }
    size_t symbolCount() const { return visibleSymbols.size() + contextSymbols.size(); }

    // Index the saved keys only on entry. Neither the scene geometry nor its
    // labels need to be copied or walked again as the wearer changes pages.
    void indexVisible() {
        visibleSymbols.clear();
        if (showVectors()) {
            for (size_t i = 0; i < layers.size(); ++i) {
                const auto& l = layers[i];
                if (!l.visible)
                    continue;
                for (size_t j = 0; j < l.legend.size(); ++j)
                    if (tool != Tool::ConfirmFlags || l.legend[j].symbol != Symbol::Point)
                        visibleSymbols.emplace_back(i, j);
            }
        }
        refreshContext();
    }
    // Reflect the view on returning to the model. Flags and avatars themselves
    // yield to the panel while it is open. Room updates can change their key.
    void refreshContext() {
        contextSymbols = modelKey(true);
        if (!showVectors())
            return;
        auto point = [&](uint32_t color, string label) {
            contextSymbols.push_back({color, Symbol::Point, std::move(label)});
        };
        if (mode == Mode::Field || tool == Tool::ConfirmFlags) {
            if (flagA)
                point(swatchColor(gold), "Reference flag A");
            if (flagB)
                point(swatchColor(aqua), "Reference flag B");
        }
        if (candidate)
            point(swatchColor(gold), "Proposed reference mark");
        if (!draft.empty()) {
            point(swatchColor(gold), "Draft vertex");
            if (draft.size() > 1)
                contextSymbols.push_back({swatchColor(gold), Symbol::Line,
                                          sketch == Sketch::Circle ? "Draft circle"
                                          : sketch == Sketch::Rectangle ? "Draft rectangle" : "Draft path"});
        }
        Legend key;
        for (size_t i = 0; i < pins.size(); ++i) {
            const auto& pin = pins[i];
            const auto count = pin.at("points").size();
            if (!marks[i].flag && !marks[i].path)
                continue;
            auto color = argb(pin.value("color", ""));
            auto label = pin.value("label", "Mark");
            if (marks[i].flag)
                key.add(color, Symbol::Point, (count > 1 ? "Start flag · " : "Pin · ") + label);
            if (marks[i].path)
                key.add(color, Symbol::Line, "Path · " + label);
        }
        contextSymbols.insert(contextSymbols.end(), key.items.begin(), key.items.end());
        for (const auto& peer : people)
            if (peer.point || table())
                point(peer.color, (peer.point ? "Pointer · " : "Participant · ") + peer.name);
    }
    int keyPages() const {
        return std::max(1, int((symbolCount() + legendRows - 1) / legendRows));
    }
    bool flowControls() const { return tab == Layers && flow.layer >= 0 && page == flowPage; }
    const LayerPage& layerGroup() const { return groups.at(page - 1 - (flow.layer >= 0)); }
    int projectStart() const { return tab == Edit ? projectLayerPage : 1 + int(groups.size()) + (flow.layer >= 0); }
    bool projectPage() const { return (tab == Edit || tab == Layers) && page >= projectStart(); }
    bool canPickFlow() const {
        return tool == Tool::Look || tool == Tool::Teleport || tool == Tool::Runoff;
    }
    int pages() const {
        if (site)
            return siteDetails() + 1;
        if (tab == View)
            return table() ? sitePage + 1 : 1;
        if (tab == Layers || tab == Edit)
            return projectStart() + (shared() && ready() ? projectLayers.pages() : 0);
        if (tab == LegendView)
            return keyPages();
        if (tab == Details)
            return std::max(1, int(readings.size()));
        if (tab == Guide)
            return int(std::size(guideCards));
        if (tab == Team)
            return (shared() ? 1 : 0) + std::max(1, (int(projects.size()) + 2) / 3);
        return 1;
    }
    void toggle(int index) {
        auto& l = layers.at(index);
        lastLayer = index;
        l.visible = !l.visible;
        vectorsDirty = true;
    }
    void modelSwitch(bool trees) {
        bool& enabled = trees ? cover.treesVisible : cover.buildingsVisible;
        if (showTerrain() && (trees ? cover.treeCount : cover.buildingCount))
            enabled = !enabled;
    }
    void flowAction(int i) {
        if (i == 0) {
            toggle(flow.layer);
        } else if (i == 1) {
            flow.playing = !flow.playing;
        } else if (i == 2) {
            flow.rate = flow.rate == 2.f ? .5f : flow.rate * 2.f;
        } else if (i == 3) {
            if (!showFlow())
                toggle(flow.layer);
            select(Tool::Runoff);
        } else if (i == 4) {
            flow.pick.reset();
        } else if (i == 5 && flow.pick && (table() || mode == Mode::Walk)) {
            auto dir = flow.face(!table());
            walk(flow.pick->ground, std::atan2(forward.x, -forward.z) - std::atan2(dir.x, -dir.z));
            select(Tool::Look);
            section(Layers, flowPage);
            notify("Facing downstream · Back returns to table");
        }
    }
    void layerAction(int i) {
        if (flowControls()) {
            flowAction(i);
        } else if (page) {
            const auto& rows = layerGroup().rows;
            if (size_t(i) < rows.size())
                toggle(rows[i]);
        } else if (i < 2)
            modelSwitch(i == 0);
        else {
            for (auto& layer : layers)
                layer.visible = i == 5   ? layer.initial
                                : i == 4 ? false
                                         : layer.id == "boundary" || category(layer.id) == i - 2;
            vectorsDirty = true;
            if (i == 3 && flow.layer >= 0)
                section(Layers, flowPage);
        }
    }
    void command(const string& intent) {
        if (intent == "pauseFlow" || intent == "playFlow") {
            if (flow.layer < 0) {
                voiceNote = "No modeled runoff in this save.";
                return;
            }
            if (!showFlow() && intent == "playFlow")
                toggle(flow.layer);
            flow.playing = intent == "playFlow";
            section(Layers, flowPage);
            return;
        }
        if (intent == "site") {
            if (table())
                section(View, sitePage);
            else
                voiceNote = "Use Home first, then View and the left arrow.";
            return;
        }
        if (intent == "home") {
            recenter();
            return;
        }
        if (intent == "help" || intent == "layers" || intent == "menu") {
            if (!menuOpen)
                panel();
            section(intent == "help" ? Guide : intent == "layers" ? Layers : View);
            return;
        }
        if (intent == "ar" || intent == "vr") {
            if (!table() || (intent == "ar" && !hasMR)) {
                voiceNote = "Return Home first or check passthrough.";
                return;
            }
            switchTable(intent == "ar");
            panel();
            return;
        }
        if (intent == "sources") {
            inspectPanel(0);
            return;
        }
        if (intent == "trees" || intent == "buildings") {
            bool trees = intent == "trees";
            if (showTerrain() && (trees ? cover.treeCount : cover.buildingCount)) {
                (trees ? cover.treesVisible : cover.buildingsVisible) = true;
                panel();
                notify(cover.note);
                return;
            }
            if (trees) {
                voiceNote = "No canopy model in this view.";
                return;
            }
        }
        string id = intent == "groundwater" ? "wells" : intent;
        for (size_t i = 0; i < layers.size(); i++) {
            if (layers[i].id != id)
                continue;
            layers[i].visible = true;
            vectorsDirty = true;
            if (id == "soil" || id == "wells") {
                for (size_t j = 0; j < readings.size(); ++j)
                    if (readings[j].layer == int(i) && readings[j].legend.empty()) {
                        if (j + 1 < readings.size() && readings[j + 1].layer == int(i) &&
                            (id == "wells" || readings[j + 1].text.find("Representative") != string::npos))
                            ++j;
                        inspectPanel(int(j));
                        return;
                    }
            }
            panel();
            notify(layers[i].title + " shown");
            return;
        }
        voiceNote = intent == "groundwater" ? "No in-study wells in this save. Depth unknown."
                    : intent == "soil"      ? "No soil boundaries in this save."
                                            : "Layer unavailable for this study.";
    }
    void voiceEvent(const string& event) {
        if (event.empty())
            return;
        if (event == "unavailable" || event == "ready" || event == "granted" || event == "denied" ||
            event == "permission") {
            voiceAvailable = event != "unavailable";
            speechPending = false;
            voiceNote = event == "denied"       ? "Microphone off. Use the actions below."
                        : event == "permission" ? "Check microphone permission."
                        : event == "granted"    ? "Permission granted. Select Listen again."
                                                : "";
            return;
        }
        if (!asking() || !speechPending)
            return;
        if (event == "listening") {
            voiceNote = "Listening… Try “show soil levels”";
            return;
        }
        speechPending = false;
        voiceNote = "";
        if (event == "retry" || event == "unknown")
            voiceNote = "Try “show contours” or choose an action.";
        else
            command(event);
    }
    const Json* removable(bool selected = false) const {
        if (!canMark())
            return nullptr;
        auto allowed = [&](const Json& pin) {
            return pin.value("canDelete", !shared()) &&
                   pin.value("layerId", "") == projectLayers.target().id;
        };
        if (selected) {
            if (!selection || selection->feature.kind != MapFeature::Annotation)
                return nullptr;
            const auto& pin = pins[selection->feature.record];
            return allowed(pin) ? &pin : nullptr;
        }
        for (auto it = pins.rbegin(); it != pins.rend(); ++it)
            if (allowed(*it))
                return &*it;
        return nullptr;
    }
    static string deleteKey(const Json& mark) {
        return mark.at("id").get<string>() + "/" + to_string(mark.value("version", 1));
    }
    void removeMark(bool selected) {
        if (const auto* mark = removable(selected)) {
            if (pendingDelete != deleteKey(*mark)) {
                pendingDelete = deleteKey(*mark);
                return;
            }
            issue({{"op", "delete"}, {"id", mark->at("id")}, {"version", mark->value("version", 1)}});
            pendingDelete.clear();
        }
    }
    void projectAction(int i) {
        if (i == 5) {
            section(Edit);
            return;
        }
        if (i == 4) {
            stopMatching();
            if (!projectLayers.showAll())
                return;
        } else {
            const size_t row = 2 * (page - projectStart()) + i / 2;
            if (row >= projectLayers.rows.size() || (marking() && row == projectLayers.active))
                return;
            auto& layer = projectLayers.rows[row];
            // Toggle the state shown on the button, even when it came from the presenter.
            bool visible = layer.visible;
            stopMatching();
            if (i % 2 == 0)
                layer.visible = !visible;
            else {
                if (!writable() || marking())
                    return;
                projectLayers.active = row;
                section(Edit);
                if (layer.visible)
                    return;
                layer.visible = true;
            }
        }
        legendDirty = true;
        indexAnnotations();
        aimed.reset();
        if (selection && selection->feature.kind == MapFeature::Annotation) {
            auto updated = inspect(selection->sample);
            if (updated.feature == selection->feature)
                selection = updated;
            else
                clearInspection();
        }
    }
    void editAtSelection(Tool desired, Sketch shape = Sketch::Path) {
        if (!canMark() || !selection || tool != Tool::Look)
            return;
        // Snap to the displayed ground, never an elevated overlay or line.
        const auto p = selection->nearest;
        auto ground = terrain.intersect({{p.x, terrain.highest + 1, p.z}, {0, -1, 0}});
        if (!ground) {
            panel();
            notify("No ground here · select a covered point");
            return;
        }
        select(desired);
        sketch = shape;
        choose(*ground);
    }
    int controlAt(const optional<V>& uv, bool closingPinch) const {
        if (!uv)
            return -1;
        int key = menuOpen ? buttonAt(*uv) : dockAt(*uv);
        // A closing pinch may drift a few pixels into a gutter. Never jump
        // to a different hand or override another button under the ray.
        const int prior = menuOpen ? hover : dockHover;
        if (closingPinch && key < 0 && prior >= 0) {
            Rect box = menuOpen ? control(prior) : dockControl(prior);
            if ((menuOpen ? panelPixels : stripPixels).covers(box, *uv, 12))
                return prior;
        }
        return key;
    }
    bool enabled(int key) const {
        if (key == ToggleLegend)
            return menuOpen ? tab == LegendView : showVectors();
        if (key == MovePanel || key == SizePanel)
            return true;
        if (!menuOpen)
            return (key == 0 && !aligning()) || key == 1 || (key == 2 && table() && hasMR && ready());
        if (key == 26 || key == 27)
            return photoKey.empty() ? pages() > 1 : photoCount() > 1;
        if (site && key >= 10 && key < 16)
            return key - 10 < pages();
        if (key >= 20 && key <= 25) {
            if (!hud.contains("cells"))
                return false;
            const auto& cell = hud.at("cells").at(key - 20);
            return cell.is_object() && cell.value("enabled", true);
        }
        return key >= 0;
    }
    void button(int key) {
        if (key == ToggleLegend) {
            pinnedPage = page;
            panels.layout.pinned = !panels.layout.pinned;
            panel();
            return;
        }
        if (key == ResetLayout) {
            const bool pinned = panels.layout.pinned;
            panels.layout = {};
            panels.layout.pinned = pinned;
            centerPanels();
            return;
        }
        if (key == 30) {
            panel();
            return;
        }
        if (key == 29) {
            recenter();
            return;
        }
        if (key == 28) {
            if (site)
                section(View, siteDetails());
            else
                section(Guide);
            return;
        }
        if (key >= 10 && key < 10 + int(std::size(tabs))) {
            if (site) {
                section(View, key - 10);
                return;
            }
            if (key == 10 + Details && legendTab()) {
                if (tab == LegendView)
                    page = 0;
                else
                    section(LegendView);
                return;
            }
            if (key == 10 + Details && tab == Layers && page > 0 && !projectPage()) {
                // Details follows the last layer changed on this page.
                if (flowControls()) {
                    inspectPanel(profilePage);
                    return;
                }
                const auto& rows = layerGroup().rows;
                int index = std::find(rows.begin(), rows.end(), lastLayer) != rows.end() ? lastLayer
                                                                                          : rows.front();
                for (size_t i = 0; i < readings.size(); ++i)
                    if (readings[i].layer == index) {
                        inspectPanel(int(i));
                        return;
                    }
            }
            section(key - 10);
            return;
        }
        if (key == 26 || key == 27) {
            if (!photoKey.empty()) {
                const int count = photoCount();
                if (count > 1)
                    openPhoto((photoIndex + count + (key == 26 ? -1 : 1)) % count);
                return;
            }
            pendingDelete.clear();
            page = (page + pages() + (key == 26 ? -1 : 1)) % pages();
            return;
        }
        int i = key - 20;
        if (i < 0 || i >= 6 || !enabled(key))
            return;
        if (tab == Guide) {
            const auto& card = guideCards[page];
            if (i == 4) {
                if (card.destination == Edit && card.page == projectLayerPage && !shared())
                    section(Team);
                else
                    section(card.destination, card.page);
            }
            if (i == 5) {
                if (page + 1 < pages())
                    ++page;
                else
                    panel();
            }
        } else if (tab == LegendView) {
            if (i == 4)
                section(Layers);
            else if (i == 5)
                section(Details);
        } else if (tab == Details) {
            if (!photoKey.empty()) {
                if (i == 4)
                    closePhoto();
                else if (i == 5 && photoStatus == "failed")
                    openPhoto(photoIndex);
                return;
            }
            if (i == 5 && photoCount() > 0) {
                openPhoto(0);
                return;
            }
            int layer = readings.at(page).layer;
            if (i == 4 && selectedRecord() && tool == Tool::Look)
                section(Edit, writable() ? editHerePage : projectLayerPage);
            else if (i == 4 && page == profilePage)
                section(Layers, flowPage);
            else if (i == 4 && layer >= 0)
                toggle(layer);
            else if (i == 4)
                section(Layers);
            else if (i == 5)
                panel();
        } else if (tab == Ask) {
            if (i == 0) {
                startVoice = true;
                speechPending = true;
                voiceNote = "Starting microphone…";
            } else {
                constexpr const char* intents[] = {"",     "sources", "soil", "groundwater",
                                                   "flow", "contours"};
                command(intents[i]);
            }
        } else if (tab == View) {
            if (site && (page == 0 || page == siteDetails())) {
                siteButton(i);
                return;
            }
            if (!site && page == sitePage && table()) {
                if (i == 4 && siteAllowed() && !siteBusy) {
                    siteStatus = "Opening local file…";
                    requestSite = siteBusy = true;
                } else if (i == 5)
                    section(shared() || !state.value("pairCode", "").empty() ? Team : View);
                return;
            }
            if (page == 3 && table()) {
                if (i < 5) {
                    backdrop = i;
                    switchTable(false);
                } else
                    switchTable(true);
                return;
            }
            if (table() && (page == 2 || page == 1 || (page == 0 && i == 5)))
                independent();
            if (page == 2 && table()) {
                if (i < 4) {
                    const V right = cross(forward, up);
                    placement.anchor =
                        placement.anchor + (i < 2 ? right : forward) * (i % 2 == 0 ? -.15f : .15f);
                } else if (i == 4) {
                    placement.yaw = std::atan2(forward.x, -forward.z);
                    live.north = placement.yaw;
                } else
                    recenter();
                return;
            }
            if (page == 1 && table()) {
                if (i < 2)
                    placement.scale =
                        std::clamp(placement.scale * (i == 0 ? .78f : 1.28f), .3f / span(), 7.5f / span());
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
            case 1:
                if (table())
                    switchTable(i == 0);
                else if (mode == Mode::Walk) {
                    returnToTable();
                    switchTable(i == 0);
                } else {
                    recenter();
                    switchTable(i == 0);
                }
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
                placement.exaggeration = placement.exaggeration >= 4 ? 1 : placement.exaggeration >= 2 ? 4 : 2;
                break;
            }
        } else if (projectPage()) {
            projectAction(i);
        } else if (tab == Layers) {
            layerAction(i);
        } else if (tab == Edit) {
            if (i != 5)
                pendingDelete.clear();
            if (page == shapesPage) {
                auto shape = i % 2 ? Sketch::Rectangle : Sketch::Circle;
                if (i < 2) {
                    select(Tool::Path);
                    sketch = shape;
                } else if (i < 4)
                    editAtSelection(Tool::Path, shape);
                else
                    section(Edit, i == 4 ? editHerePage : 0);
                return;
            }
            if (page == editHerePage) {
                if (i < 2)
                    editAtSelection(i == 0 ? Tool::Pin : Tool::Path);
                else if (i == 2)
                    kind = (kind + 1) % std::size(types);
                else if (i == 3)
                    quickNote = (quickNote + 1) % std::size(quickNotes);
                else if (i == 4)
                    section(Edit);
                else
                    removeMark(true);
                return;
            }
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
            case 5:
                removeMark(false);
                break;
            }
        } else if (shared() && page == 0) {
            teamAction(i);
        } else {
            const int row = (page - (shared() ? 1 : 0)) * 3 + i - 3;
            if (i == 0)
                issue({{"op", state.value("connected", false)       ? "logout"
                              : state.value("pairCode", "").empty() ? "pair"
                                                                    : "cancel"}});
            else if (i == 1)
                issue({{"op", "refresh"}});
            else if (i == 2)
                issue({{"op", "demo"}});
            else if (size_t(row) < projects.size())
                issue({{"op", "open"}, {"id", projects.at(row).at("id")}});
        }
    }
    Json pins = Json::array(), projects = Json::array();
    void menu() {
        string note, sub, headline, story;
        auto cells = Json::array();
        auto cell = [&](string label, bool on = false, bool enabled = true, uint32_t color = 0) {
            cells.push_back(
                {{"text", label}, {"on", on && enabled}, {"enabled", enabled}, {"color", color}});
        };
        auto layerCell = [&](const Layer& layer, const string& text) {
            const auto& key = layer.legend;
            cell(text, layer.visible, true, key.empty() ? layer.color : key.front().color);
            if (key.size() > 1)
                cells.back()["accent"] = key[1].color;
        };
        const string position = to_string(page + 1) + " / " + to_string(pages());
        if (tab == Guide || tab == Details || tab == LegendView) {
            for (int k = 0; k < 4; k++)
                cells.push_back(nullptr);
            if (tab == Guide) {
                auto& card = guideCards[page];
                headline = card.title;
                story = card.description;
                if (card.destination == Edit && card.page == projectLayerPage && !shared()) {
                    story = "Open a shared property in Team to see its projects together. Switch layers in "
                            "Edit and select a mark for notes. Demo marks stay local.";
                    cell("Open Team");
                } else if (card.destination == Edit && card.page != projectLayerPage && shared() &&
                           !writable()) {
                    story =
                        "You have view access. Select a flag or path for its author and notes in Details. "
                        "Use Edit to share a pointer. Ask the owner for editing access.";
                    cell("Explore controls");
                } else if (card.destination == Layers && card.page == flowPage && flow.layer < 0) {
                    story = "No modeled routes in this save. Open Water in the browser, check terrain and "
                            "the upstream threshold, then save a new revision.";
                    cell("Flow controls", false, false);
                } else if (card.page == sitePage && !table()) {
                    story = "Use Home to return to the table, then choose View and the left arrow to "
                            "open a private site model.";
                    cell("Site model", false, false);
                } else
                    cell(card.action);
                cell(page + 1 == pages() ? "Finish tour" : "Continue  ›", true);
                note = "Getting started   " + position;
                sub = "Close to skip · Guide to replay";
            } else if (tab == LegendView) {
                headline = "Visible layers";
                if (!symbolCount())
                    story = "No overlay colors to show. Open Layers and turn on an available overlay.";
                cell("Back to Layers");
                cell("Sources");
                note = "Legend   " + position;
                sub = mode == Mode::Field ? "Advisory placement · verify against known marks"
                                          : "Shading varies with lighting. Select ground for elevation.";
            } else if (!readings.empty()) {
                auto& entry = readings.at(page);
                headline = entry.title;
                story = entry.text;
                if (page == profilePage) {
                    cell("Flow controls");
                    sub = "Next · source and limits";
                } else if (entry.layer >= 0) {
                    auto& layer = layers[entry.layer];
                    layerCell(layer, layer.visible ? "Hide layer" : "Show layer");
                    sub = to_string(layer.paths.size()) +
                          (layer.paths.size() == 1 ? " path · " : " paths · ") +
                          to_string(layer.markers.size()) +
                          (layer.markers.size() == 1 ? " point" : " points");
                } else if (selectedRecord() && tool == Tool::Look) {
                    cell(writable() ? "Edit here" : "Project layers");
                } else {
                    cell("Explore layers");
                    sub = to_string(terrain.vertices.size()) + " terrain nodes · " +
                          to_string(layers.size()) + " layers";
                }
                const bool inspector = panelMode() == PanelMode::Inspector;
                cell(inspector ? "Close details" : "Back to map");
                if (selectedRecord()) {
                    note = "Selection   " + to_string(page) + " / " + to_string(inspectionCount);
                    sub = size_t(page) < inspectionCount ? "Next for more" : "Next for study records";
                    if (inspector)
                        sub = "Select another point on the map · " + sub;
                } else
                    note = (entry.legend.empty() ? "Property details   " : "Legend   ") + position;
                if (!entry.legend.empty() && entry.layer < 0)
                    sub = "Lighting changes the shade. Select ground for elevation.";
                if (page == profilePage && flow.pick) {
                    headline = flow.reaches[flow.pick->reach].label;
                    note = reachNote();
                    sub = inspector ? "Gold marks the station · Select another point"
                                    : "Saved elevations · gold marks your station";
                }
            }
        } else if (tab == Ask) {
            cell(speechPending    ? "Listening…"
                 : voiceAvailable ? "Listen once"
                                  : "Voice unavailable",
                 speechPending, voiceAvailable && !speechPending);
            cell("Summarize sources");
            cell("Show soil levels");
            cell("Show groundwater");
            cell("Show drainage", false, flow.layer >= 0);
            cell("Show contours");
            note = voiceNote.empty() ? (voiceAvailable ? "Try “show site model” or “switch to VR”"
                                                       : "Use the buttons without a microphone")
                                     : voiceNote;
            sub = voiceAvailable ? "One English command · on device · no recording saved"
                                 : "On-device English speech is unavailable";
        } else if (site && site->gaussian && page == siteDetails()) {
            cell(site->pointsRequired ? "Points only" : site->pointsOnly ? "Use splats" : "Use points",
                 false, !site->pointsRequired);
            cell("Start camera in VR");
            bool skip = site->views > site->skip();
            cell("Back " + to_string(site->skip()) + " cameras", false, skip);
            cell("Ahead " + to_string(site->skip()) + " cameras", false, skip);
            cell("View controls");
            cell("Close site model");
            note = to_string(site->count) + " splats · " + to_string(site->views) + " cameras";
            sub = "Unscaled · private · no survey or field alignment";
        } else if (site && page == siteDetails()) {
            for (int k = 0; k < 4; k++)
                cells.push_back(nullptr);
            headline = site->synthetic ? "Synthetic example" : "Private site model";
            story = site->review;
            cell("View controls");
            cell("Close site model");
            note = to_string(site->count) + " derived points · " + to_string(site->views) + " of " +
                   to_string(site->total) + " images";
            sub = "Unverified · no field alignment or walkable surface";
        } else if (site && !page) {
            cell("AR tabletop", mode == Mode::Table, hasMR);
            cell("VR tabletop", mode == Mode::Studio);
            cell("Previous camera", false, site->cameras.size() > 1);
            cell(table() ? "Camera " + to_string(site->camera + 1) + " in VR" : "Next camera", false,
                 table() || site->cameras.size() > 1);
            cell("Fit in front");
            cell("Close site model");
            note = to_string(site->cameras.size()) +
                   (site->cameras.size() == 1 ? " camera stop" : " camera stops") + " · stay stationary";
            sub = "Derived points · private · separate from the survey";
            if (site->gaussian) {
                note = "Camera " + to_string(site->camera + 1) + " / " + to_string(site->views);
                const auto time = site->cameras[site->camera].seconds;
                if (time >= 0)
                    note += " · clip +" + to_string(int(std::round(time))) + " s";
                note += " · stay still";
                sub = site->pointsRequired ? "Point fallback · private · unscaled"
                      : site->pointsOnly   ? "Points · private · unscaled"
                                           : "Adaptive splats · private · unscaled";
            }
        } else if (tab == View && page == sitePage && table()) {
            for (int k = 0; k < 4; k++)
                cells.push_back(nullptr);
            headline = "Site model";
            story = "Copy a centered file from Site capture to your headset. Open a private JSON point view "
                    "or a .lfgauss model for adaptive Gaussian splats.";
            bool team = shared() || !state.value("pairCode", "").empty();
            cell("Open 3D view", false, siteAllowed() && !siteBusy);
            cell(team ? "Open Team" : "View controls");
            note = shared()             ? "Team → Projects → Local demo to leave"
                   : team               ? "Finish or cancel pairing first"
                   : !siteAllowed()     ? "Finish your current tool or use Back first"
                   : siteStatus.empty() ? "Local only · JSON ≤6 MB · ≤500k splats"
                                        : siteStatus;
            sub = "View only · no upload or alignment to the study";
        } else if (tab == View && page == 3 && table()) {
            const char* settings[] = {"Pine ridge", "Black", "Spruce", "Slate", "Dusk"};
            for (int i = 0; i < 5; i++)
                cell(settings[i], mode == Mode::Studio && backdrop == i);
            cell("AR · passthrough", mode == Mode::Table, hasMR);
            note = "Background   " + position;
            sub = "Decorative scenery · your table stays in place";
        } else if (tab == View && page == 2 && table()) {
            cell("Move left");
            cell("Move right");
            cell("Bring closer");
            cell("Move away");
            cell(site ? "Face forward" : "Orient north");
            cell("Fit in front");
            note = "Pan the table   " + position;
            sub = "Home fits the model in front of you";
        } else if (tab == View && page == 1 && table()) {
            cell("Zoom out");
            cell("Zoom in");
            cell("Turn left");
            cell("Turn right");
            cell("Lower table");
            cell("Raise table");
            note = "Table placement   " + position;
            sub = site ? "Next · move and face forward" : "Next · pan by hand and face north";
        } else if (tab == View) {
            cell(table() ? "AR · passthrough" : "Return to AR table", mode == Mode::Table,
                 hasMR && ready());
            cell(table() ? "VR · studio" : "Return to VR table", mode == Mode::Studio,
                 ready() && mode != Mode::Field);
            cell("Walk here in VR", mode == Mode::Walk, ready() && mode != Mode::Field);
            cell("Field · review A + B", mode == Mode::Field, canAlign() && table());
            cell("Aerial", aerial && mode != Mode::Field, image && mode != Mode::Field);
            const long hundredths = std::lround(100 * placement.exaggeration);
            string relief = to_string(hundredths / 100);
            if (hundredths % 100) {
                relief += "." + to_string(hundredths / 10 % 10);
                if (hundredths % 10)
                    relief += to_string(hundredths % 10);
            }
            cell("Relief   ×" + relief, false, table());
            note = table() ? "‹  Site model     ·     View   " + position + "     ·     Move  ›"
                           : "Home · return to tabletop";
            sub = !fieldEligible ? terrainNote
                  : !hasMR       ? "Passthrough unavailable · VR only"
                  : !hasStage    ? "Floor tracking unavailable · field disabled"
                  : !canAlign()  ? "Choose two known survey points in Edit first"
                                 : "Field needs two known marks and tracked floor";
        } else if (projectPage()) {
            const auto first = size_t(2 * (page - projectStart()));
            for (size_t index = first; index < first + 2; ++index) {
                if (index >= projectLayers.rows.size()) {
                    cells.push_back(nullptr);
                    cells.push_back(nullptr);
                    continue;
                }
                const auto& layer = projectLayers.rows[index];
                const bool target = index == projectLayers.active;
                cell((layer.visible ? "Hide · " : "Show · ") + layer.name, layer.visible,
                     !marking() || !target);
                cell(!writable()               ? "View only"
                     : target && targetVisible() ? "Current target"
                                               : "Use for marks",
                     target && targetVisible(), writable() && !marking());
                if (hover == 20 + int((index - first) * 2) || hover == 21 + int((index - first) * 2))
                    sub = layer.name + (layer.author.empty() ? "" : " · " + layer.author);
            }
            cell("Show all projects");
            cell("Edit tools");
            note = "Project layers   " + to_string(page - projectStart() + 1) + " / " +
                   to_string(projectLayers.pages());
            if (sub.empty())
                sub = marking() ? "Finish or cancel drawing to switch targets"
                    : live.presenting() ? "Followers can match the layers you show"
                    : live.localHidden ? "Changing a layer ends matching"
                    : "Visibility changes on this headset only";
        } else if (tab == Layers) {
            int total = 0;
            for (auto& l : layers)
                if (l.visible)
                    ++total;
            if (!page) {
                cell(cover.treeCount ? "Canopy clusters · " + to_string(cover.treeCount)
                                     : "No canopy model",
                     cover.treesVisible, showTerrain() && cover.treeCount > 0,
                     cover.treeCount ? swatchColor(cover.leaf) : 0);
                const V roof = cover.estimatedCount ? cover.estimatedRoof : cover.mappedRoof;
                cell(cover.buildingCount ? "3D buildings · " + to_string(cover.buildingCount)
                                         : "No building model",
                     cover.buildingsVisible, showTerrain() && cover.buildingCount > 0,
                     cover.buildingCount ? swatchColor(roof) : 0);
                if (cover.estimatedCount && cover.estimatedCount < cover.buildingCount)
                    cells.back()["accent"] = swatchColor(cover.mappedRoof);
                cell("Plan only");
                cell("Water only", false, std::any_of(layers.begin(), layers.end(), [](auto& l) {
                         return category(l.id) == 1;
                     }));
                cell("Hide overlays");
                cell("Saved overlays");
                note = "Layers   " + position + "   ·   " + to_string(total) + " vector overlays on";
                sub = hover == 20 || hover == 21
                          ? (cover.note.empty() ? "No 3D cover in this save" : cover.note)
                      : shared()        ? "‹  Project layers   ·   Legend for visible colors"
                      : flow.layer >= 0 ? "Legend for visible colors · Next for flow"
                      : pages() > 1     ? "Legend for visible colors · Next for overlays"
                                        : "Legend for visible colors";
            } else if (flowControls()) {
                const auto& layer = layers[flow.layer];
                const bool active = showFlow();
                cell(layer.title, active, true, layer.color);
                cell(flow.playing ? "Pause pulses" : "Play pulses", false, active);
                cell(flow.rate == .5f   ? "Speed   ×0.5"
                     : flow.rate == 1.f ? "Speed   ×1"
                                        : "Speed   ×2",
                     false, active);
                cell("Pick reach", false, canPickFlow());
                cell("Clear pick", false, flow.pick.has_value());
                const bool step = mode == Mode::Walk && flow.pick;
                const bool advance = step && flow.nextStop() != flow.pick->station;
                cell(!step                 ? "Face flow in VR"
                     : flow.nextStop() > 0 ? "Next downstream"
                                           : "Start of reach",
                     false, (table() || advance) && active && canPickFlow() && flow.pick.has_value());
                note = flow.pick ? flow.reaches[flow.pick->reach].label
                                 : "Modeled runoff  ·  " + to_string(flow.reaches.size()) + " reaches";
                sub = flow.pick ? reachNote() + " · Details for profile"
                                : "Direction only · pale blue may miss inflow";
                if (!canPickFlow())
                    sub = "Finish or cancel your current tool to pick";
                else if (hover == 20)
                    sub = layer.note;
                else if (hover == 21 || hover == 22)
                    sub = "Animation only · speed and depth unknown";
                else if (hover == 23)
                    sub = "Select a blue line for length and ground change";
                else if (hover == 25)
                    sub = "Stay still · Back returns to this table";
            } else {
                const auto& group = layerGroup();
                for (int k : group.rows) {
                    auto& l = layers[k];
                    if (hover == 20 + int(cells.size()))
                        sub = l.note.substr(0, l.note.find('\n'));
                    layerCell(l, l.title);
                }
                note = group.title + "   " + position + "   ·   " + to_string(total) + " active";
                if (sub.empty())
                    sub = "Toggle a layer · Details shows colors and sources";
            }
        } else if (tab == Edit && page == shapesPage) {
            const bool available = canMark() && tool == Tool::Look;
            cell("Circle", false, available);
            cell("Rectangle", false, available);
            cell("Center at selection", false, available && selection.has_value());
            cell("Corner at selection", false, available && selection.has_value());
            cell("Label & note");
            cell("Edit tools");
            note = !writable()                       ? "Ask the owner for edit access"
                   : !targetVisible()                ? "Projects → Use for marks before editing"
                   : !available                      ? "Finish or cancel your current tool"
                                                     : "Choose center and edge, or opposite corners";
            sub = shared() ? "Target · " + projectLayers.target().name + " · Projects ›"
                           : "Save a closed path on this headset";
        } else if (tab == Edit) {
            const auto& layer = projectLayers.target();
            const bool here = page == editHerePage;
            const bool fromPoint = canMark() && tool == Tool::Look && selection;
            if (here) {
                cell(shared() ? "Share pin here" : "Save pin here", false, fromPoint);
                cell("Start path here", false, fromPoint);
            } else {
                cell("Place a pin", tool == Tool::Pin, canMark());
                cell(tool == Tool::Path ? "Save path" : "Sketch path", tool == Tool::Path,
                     canMark() && (tool != Tool::Path || draft.size() > 1));
            }
            cell("Label · " + string(types[kind]), false, writable(), argb(colors[kind]));
            if (here) {
                cell(quickNote ? quickNotes[quickNote] : "Note · none", false, writable());
                cell("Edit tools");
            } else {
                cell("Set flags A + B", false, fieldEligible && hasMR && hasStage && table() && ready());
                cell(tool == Tool::Point ? "Stop pointing" : "Share pointer", tool == Tool::Point,
                     shared() && (!live.connected() || liveTable()));
            }
            auto mark = removable(here);
            cell(!pendingDelete.empty() ? "Confirm delete"
                 : here                 ? "Delete selection"
                                        : "Delete latest",
                 false, mark != nullptr);
            note = state.value("status", "");
            if (here)
                note =
                    selection ? "At " + featureName(selection->feature) : "Inspect the map to mark a point";
            if (mark && !pendingDelete.empty())
                note =
                    "Remove " + mark->value("label", "mark") + " by " + mark->value("author", "team") + "?";
            sub = shared() ? (here ? "Target · " + layer.name + " · Shapes ›"
                                   : "‹ Projects · " + layer.name + " · Notes ›")
                           : "Demo · changes stay on this headset · Notes ›";
            if (hover == 24 && !here && live.connected() && tool != Tool::Point)
                sub = "Everyone here sees where you aim";
            else if (layer.visible && !targetVisible())
                sub = "‹ Projects → Use for marks before drawing";
            else if (!layer.visible)
                sub = here ? "Show your target before editing · Shapes ›"
                           : "‹ Projects · show your target before editing";
            else if (!here && quickNote)
                sub = string(quickNotes[quickNote]) + " · " + layer.name;
            else if (here && !shared())
                sub = "Cycle Note for your next mark · Shapes ›";
        } else if (shared() && page == 0) {
            bool canShare = live.connected() && liveTable();
            cell(live.stopping ? "Stopping…" : live.presenting() ? "Stop presenting"
                 : live.following ? "Explore freely" : live.presenter.empty() ? "Present" : "Follow",
                 live.presenting() || live.following,
                 canShare && !live.stopping && (live.presenting() || !marking()));
            cell(live.localHidden ? "Use my layers" : "Match project layers", live.localHidden.has_value(),
                 live.following && !marking());
            cell("Focus selection", false, liveTable() && selection && tool == Tool::Look);
            cell(tool == Tool::Point ? "Stop pointing" : "Share pointer", tool == Tool::Point,
                 !marking() && liveTable());
            cell(live.preview ? "Hide live sketch" : "Show sketch live", live.preview, canShare && writable());
            cell("Projects ›");
            note = state.value("connecting", false) && !live.connected() ? "Connecting…"
                 : !live.connected() ? "Periodic updates · retrying live session"
                 : !liveTable() ? "Return to the table for live views"
                 : live.presenting() ? "Presenting · You · Quest"
                 : live.following ? "Following " + live.name
                 : !live.name.empty() ? live.name + " is presenting"
                 : people.empty() ? "Only you here" : "Independent · " + to_string(people.size()) + " others";
            sub = hover == 23 && live.connected() && tool != Tool::Point ? "Everyone here sees where you aim"
                : hover == 24 && canShare && writable() && !live.preview ? "Everyone here will see your draft"
                : live.preview ? "Everyone here sees your draft · save to keep it"
                : live.following ? "Move the table to explore freely"
                : selection ? "Focus brings the selection to the center"
                : "Select a feature to focus · sketches private";
        } else {
            auto code = state.value("pairCode", "");
            bool connected = state.value("connected", false);
            cell(connected ? "Sign out" : code.empty() ? "Pair with phone" : "Cancel pairing");
            cell("Refresh list", false, connected);
            cell("Local demo", !shared());
            size_t start = (page - (shared() ? 1 : 0)) * 3;
            for (size_t i = start; i < projects.size() && i < start + 3; i++) {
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
        hud = {{"mode", modeName()}, {"headAim", headAim}, {"hands", useHands},    {"tab", tab},
               {"title", title},     {"hover", hover},     {"cells", cells},       {"pages", pages() > 1},
               {"note", note},       {"sub", sub},         {"headline", headline}, {"story", story},
               {"page", page},       {"total", pages()}};
        if (auto pin = selectedMark()) {
            auto& entry = readings.at(page);
            hud["title"] = pin->value("label", "Shared mark");
            auto project = projectLayers.layer(*pin);
            const string source = (project ? project->name : "General") + " · " + pin->value("author", "");
            const auto& lines = photoKey.empty() ? entry.noteLines : readings.at(1).noteLines;
            if (!lines.empty()) {
                hud["noteLines"] = lines;
                hud["markSource"] = source;
            }
            string files = resources(*pin);
            if (!files.empty()) {
                hud["note"] = files;
                hud["sub"] = "Open videos and links in Edit on the web";
            }
            if (photoCount() > 0) {
                auto action = [](const string& text) {
                    return Json{{"text", text}, {"on", true}, {"enabled", true}};
                };
                hud["cells"][5] = action("View photo");
                if (!photoKey.empty()) {
                    const bool failed = photoStatus == "failed";
                    hud["photoKey"] = photoKey;
                    hud["photoStatus"] = photoStatus;
                    hud["markSource"] = source;
                    hud["cells"][4] = action("Close photo");
                    hud["cells"][5] = failed ? action("Try again") : Json{};
                    hud["pages"] = photoCount() > 1;
                    hud["page"] = photoIndex;
                    hud["total"] = photoCount();
                    hud["note"] = "Photo " + to_string(photoIndex + 1) + " / " + to_string(photoCount()) +
                                  "   ·   " + files;
                    hud["sub"] = failed ? "Photo unavailable · check access or try again"
                                        : "Close photo to read the full note";
                }
            }
        }
        if (tab == Details && page == profilePage && flow.pick) {
            hud["profileFor"] = flow.pick->reach;
            hud["station"] = flow.pick->station;
        }
        if (site) {
            hud["site"] = true;
            hud["title"] = site->gaussian ? "Gaussian view" : site->synthetic ? "Synthetic site model" : "Site model";
            hud["tab"] = page;
            hud["tabs"] = table() ? Json::array({"View", "Scale", "Move", "Studio", "Details"})
                                  : Json::array({"View", "Details"});
        }
        if (legendTab())
            hud["legendTab"] = true;
        if (tab == LegendView) {
            hud["tab"] = Details;
            hud["pinned"] = panels.layout.pinned;
            writeLegend(hud, page);
        } else if (tab == Details && !readings.empty())
            for (const auto& item : readings[page].legend)
                swatch(hud, item);
    }
    static void swatch(Json& target, const Swatch& item, const string& title = "") {
        const char* shape = item.symbol == Symbol::Line    ? "line"
                            : item.symbol == Symbol::Point ? "point"
                                                           : "area";
        auto label = item.example ? "Includes " + item.label : item.label;
        if (!title.empty() && title != label)
            label = title + " · " + label;
        target["legend"].push_back({{"color", item.color}, {"symbol", shape}, {"label", label}});
    }
    void writeLegend(Json& target, int keyPage) const {
        bool showNote = mode != Mode::Field;
        size_t first = keyPage * legendRows;
        for (size_t i = first; i < std::min(first + legendRows, symbolCount()); ++i) {
            if (i < visibleSymbols.size()) {
                auto [layer, index] = visibleSymbols[i];
                const auto& l = layers[layer];
                swatch(target, l.legend[index], l.title);
                // These records carry study-specific intervals, grades or runoff thresholds.
                if (showNote && !l.note.empty() && (l.id == "contours" || l.id == "graded" || l.id == "flow")) {
                    target["sub"] = l.title + " · " + l.note;
                    showNote = false;
                }
            } else
                swatch(target, contextSymbols[i - visibleSymbols.size()]);
        }
    }
    // A pinned key uses the same rows as the menu. Rebuild its index only
    // on content changes, never for a pointer move or a two-hand turn.
    void pinnedKey() {
        if (!showLegend()) {
            legendDirty = true;
            legendHud.clear();
            return;
        }
        if (legendDirty) {
            indexVisible();
            pinnedPage = std::clamp(pinnedPage, 0, keyPages() - 1);
            legendDirty = false;
            legendHud.clear();
        }
        if (legendHud.value("page", -1) != pinnedPage) {
            legendHud = {{"page", pinnedPage}, {"total", keyPages()}, {"floating", true}};
            writeLegend(legendHud, pinnedPage);
        }
        if (legendHud.value("hover", -2) != legendHover)
            legendHud["hover"] = legendHover;
    }
    void hint(bool inBothHands) {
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
        if (tool == Tool::Runoff) {
            info = mode == Mode::Field ? "Advisory · Select a runoff line" : "Select a modeled runoff line";
            help = useHands ? "Index pinch to pick · Ring to cancel" : "Trigger to pick · B to cancel";
        }
        if (tool == Tool::ConfirmFlags) {
            info = "Suggested A gold / B mint · " + fieldDistance();
            help = "Select terrain only if both real marks match";
        }
        if (sketch != Sketch::Path) {
            info =
                string(sketchName(sketch)) + " · " +
                (draft.size() == 2          ? "Choose again to adjust"
                 : sketch == Sketch::Circle ? (draft.empty() ? "Set center" : "Set edge")
                                            : (draft.empty() ? "Set first corner" : "Set opposite corner"));
            help = useHands ? "Middle menu to save · Ring undo" : "X saves · B undoes";
        }
        if (marking() && shared())
            info += " · " + projectLayers.target().name;
        if (noticeDuration > 0)
            info = notice;
        else if (aimed && aimed->feature.kind != MapFeature::Ground && mode != Mode::Field)
            info = featureName(aimed->feature);
        if (tool == Tool::Look && !aligning() && mode != Mode::Field)
            help = useHands ? "Middle pinch for menu · Hold for head aim"
                            : "A menu · B back · Y fit · Select for details";
        if (site) {
            info = (site->synthetic ? "Synthetic" : "Private") + string(" · ") + modeName();
            if (site->gaussian && table())
                info += site->pointsOnly || site->pointsRequired ? " · Points" : " · Splats";
            if (!table())
                info += " " + to_string(site->camera + 1) + " / " + to_string(site->cameras.size());
            help = table() ? "Menu for cameras · Home to fit · View only"
                           : "Stay still · Menu for cameras · Back to table";
            if (!table() && site->gaussian) {
                const auto pitch = site->cameras[site->camera].forward.y;
                if (std::abs(pitch) > .5f)
                    help = pitch > 0 ? "Look up · Stay still · Back to table"
                                     : "Look down · Stay still · Back to table";
            }
        }
        if (showFlow() && tool == Tool::Look && flow.pick && mode != Mode::Field && !aimed) {
            if (noticeDuration <= 0)
                info = flow.reaches[flow.pick->reach].label;
            help = reachNote() + " · Menu for flow";
        }
        if (table() && useHands && tool == Tool::Look && ready()) {
            if (holdingTable()) {
                info = "Zoom   " +
                       to_string(int(std::round(100 * placement.scale * span() / 1.35f))) +
                       "%   ·   " + distanceLabel((placement.anchor - head).planar()) + " away";
                help = "Spread, turn or push and pull";
            } else if (inBothHands && noticeDuration <= 0)
                help = "Pinch both · Spread, turn, push or pull";
        }
        if (aimed && !holdingTable() && mode != Mode::Field && noticeDuration <= 0)
            help = useHands ? "Pinch index for details · Middle for menu" : "Trigger for details · A for menu";
        if (live.connected() && tool == Tool::Point)
            info = "Aim to share · " + string(useHands ? "Ring pinch" : "B") + " stops";
        if (live.preview && tool == Tool::Path)
            help = "Live preview · everyone here sees this sketch";
        if (liveTable() && tool == Tool::Look && !holdingTable() && noticeDuration <= 0) {
            if (live.following)
                help = "Following " + live.name + " · Team to leave";
            else if (live.presenting())
                help = "Presenting · stop in Team";
        }
        const string switchLabel = table() && hasMR && ready() ? (mode == Mode::Table ? "VR" : "AR") : "";
        if (hud.value("hint", "") != info || hud.value("help", "") != help ||
            hud.value("dock", -1) != dockHover || hud.value("switch", "") != switchLabel)
            hud = {{"hint", info},
                   {"help", help},
                   {"site", site.has_value()},
                   {"switch", switchLabel},
                   {"dock", dockHover},
                   {"aligning", aligning()}};
    }

  public:
    bool hasMR, hasStage, image = false, aerial = true, vectorsDirty = true;
    int64_t sceneVersion = 0, version = 0;
    string title = "Landform";
    Terrain terrain;
    CoverModel cover;
    FlowModel flow;
    bool showFlow() const { return showVectors() && flow.layer >= 0 && layers[flow.layer].visible; }
    bool tabletop() const { return table(); }
    bool fieldFlow() const { return mode == Mode::Field; }
    int backdrop = 0;
    optional<SiteModel> site;
    bool requestSite = false, siteBusy = false;
    bool finishSite(optional<SiteModel> model, string status = "Choose an intact 3D view from the lab") {
        if (!siteBusy)
            return false;
        siteBusy = false;
        if (!sitePageOpen()) {
            siteStatus.clear();
            return false;
        }
        if (!model) {
            siteStatus = std::move(status);
            return false;
        }
        siteStatus.clear();
        studyPlacement = placement;
        studyMode = mode;
        site = std::move(model);
        noticeDuration = 0;
        recenter();
        return true;
    }
    bool guideRequested = false, guideDismissed = false, startVoice = false;
    bool handControlPressed = false;
    bool holdingTable() const { return tabletopGesture.active(); }
    void receiveVoice(const string& event) { voiceEvent(event); }
    bool asking() const { return menuOpen && tab == Ask; }
    bool canShowGuide() const { return ready() && !site && !menuOpen && !aligning(); }
    vector<Layer> layers;
    vector<Person> people;
    Placement placement;
    // Map strokes sit behind the panels. Only targeting feedback goes above.
    Lines dynamic, pointers;
    Json hud = Json::object(), legendHud = Json::object();
    const PanelLayout& layout() const { return panels.layout; }
    void restoreLayout(PanelLayout saved) { panels.layout = saved; }
    vector<Json> outbox;
    void commandRejected(const Json& cmd) {
        if (cmd.at("op") == "photo") {
            photoStatus = "failed";
        } else if (cmd.value("type", "") == "stop") {
            live.stopping = false;
            notify("Stop unconfirmed · check Team");
        } else if (cmd.at("op") == "line" || cmd.at("op") == "pin")
            notify("Not saved · busy, try again");
        else
            notify("Action not sent · try again");
    }
    explicit World(bool mr, bool stage)
        : mode(mr ? Mode::Table : Mode::Studio), hasMR(mr), hasStage(stage) {}
    bool passthrough() const { return mode == Mode::Table || aligning() || mode == Mode::Field; }
    bool showTerrain() const { return !site && !aligning() && mode != Mode::Field && ready(); }
    bool showVectors() const { return !site && !aligning() && ready(); }
    bool showMarks() const { return showVectors() && panelMode() != PanelMode::Modal; }
    // No value means reuse the GPU buffer. An empty batch erases its old contents.
    optional<Lines> takeAnnotationPaths() { return std::exchange(pendingPaths, std::nullopt); }
    // OpenXR may stop requesting frames indefinitely. Revoke the Android
    // preview and the last uploaded HUD synchronously, without waiting for step.
    template <class Cancel, class Wipe>
    void interruptPanel(Json& cached, Cancel cancel, Wipe wipe) {
        bool photo = !photoKey.empty() || hud.contains("photoKey") || cached.contains("photoKey");
        interrupt();
        if (photo) {
            hud.clear();
            cached.clear();
            wipe();
            cancel();
        }
    }
    // A compositor interruption invalidates field placement. Do not throw away
    // a tabletop, edit or guide just because a permission dialog appeared.
    void interrupt() {
        closePhoto();
        independent();
        stopPresenting();
        live.preview = false;
        if (live.connected() && tool == Tool::Point)
            clearTool();
        live.wait = 0;
        liveMotion(0, {});
        panels.cancel();
        tabletopGesture.stop();
        inspectOnRelease.reset();
        if (!table())
            reset();
        speechPending = false;
        startVoice = false;
    }
    void reset() {
        // A new OpenXR reference space invalidates every old room transform.
        studyPlacement.reset();
        cancelSiteRequest();
        needsReset = true;
    }
    void disableCamera() {
        hasMR = false;
        if (!table() && mode != Mode::Walk)
            reset();
        if (mode != Mode::Walk)
            mode = Mode::Studio;
        notify("Passthrough unavailable · VR studio");
    }
    void load(const Json& j) {
        site.reset();
        vector<float> z;
        for (const auto& h : j.at("elevations"))
            z.push_back(h.is_number() ? h.get<float>() : NAN);
        terrain = {};
        terrain.build(z, j.at("cols"), j.at("rows"), j.at("width"), j.at("height"));
        markGeometry.boundary.clear();
        if (j.contains("boundary"))
            for (const auto& xy : j.at("boundary"))
                markGeometry.boundary.push_back({xy.at(0), 0, xy.at(1)});
        cover.load(j, terrain);
        sceneVersion = j.at("sceneVersion");
        title = j.at("title");
        terrainNote = j.contains("terrainNote") && j.at("terrainNote").is_string()
                          ? j.at("terrainNote").get<string>()
                          : "";
        // Only older v1 scenes lack the explicit proposal flag.
        proposedGrade = j.value("proposedGrade", terrainNote.starts_with("Proposed grade · base "));
        fieldEligible = !proposedGrade && j.contains("fieldEligible") && j.at("fieldEligible") == true;
        if (terrainNote.empty())
            terrainNote = "Overview only · field placement unavailable";
        if (tab == LegendView)
            section(Layers);
        layers.clear();
        lastLayer = -1;
        flow = {};
        if (tool == Tool::Runoff || marking())
            clearTool();
        for (const auto& source : j.at("layers")) {
            Layer layer{source.at("title"), argb(source.value("color", "")),
                        source.value("visible", false)};
            layer.id = source.value("id", "");
            if (layer.title.empty())
                layer.title = layer.id;
            layer.note = source.value("note", "");
            layer.initial = layer.visible;
            float width = source.value("id", "") == "keylines"   ? 4.4f
                          : source.value("id", "") == "contours" ? 1.25f
                                                                 : 2.6f;
            Legend legend;
            auto feature = [&](const Json& item, Symbol symbol) {
                const auto color = item.find("color");
                auto ink = color != item.end() && color->is_string() ? argb(*color) : layer.color;
                auto label = item.value("label", "");
                legend.add(ink, symbol, symbolLabel(layer.id, symbol, ink, label.empty() ? layer.title : label));
                const bool same = label.empty() || label == layer.title;
                return std::pair{ink, same ? layer.title : layer.title + " · " + label};
            };
            for (const auto& path : source.at("paths")) {
                const auto& pts = path.at("points");
                auto [ink, name] = feature(path, Symbol::Line);
                size_t first = layer.lines.size();
                for (size_t i = 1; i < pts.size(); i++)
                    layer.lines.push_back({fromWire(pts[i - 1]), fromWire(pts[i]), rgb(ink), width});
                layer.paths.push_back({first, layer.lines.size(), std::move(name)});
                if (layer.id == "flow")
                    flow.add(std::span<const Segment>(layer.lines).subspan(first), path.value("label", ""),
                             terrain);
            }
            if (layer.id == "flow") {
                if (flow.reaches.empty())
                    continue;
                flow.layer = int(layers.size());
                flow.finishProfiles();
                if (flow.clipped)
                    layer.note += " Display limited by terrain gaps or line budget.";
            }
            for (const auto& pin : source.at("pins")) {
                auto [ink, name] = feature(pin, Symbol::Point);
                layer.markers.push_back({fromWire(pin.at("point")), ink, std::move(name)});
            }
            layer.legend = std::move(legend.items);
            layers.push_back(std::move(layer));
        }
        indexStudy();
        indexFeatures(j.at("cols"), j.at("rows"));
        aimed.reset();
        selection.reset();
        inspectOnRelease.reset();
        flagA.reset();
        flagB.reset();
        if (fieldEligible && j.contains("flags")) {
            flagA = fromWire(j.at("flags").at("a"));
            flagB = fromWire(j.at("flags").at("b"));
        }
        people.clear();
        projectLayers = {};
        quickNote = 0;
        pins.clear();
        indexAnnotations();
        page = 0;
        vectorsDirty = true;
        reset();
    }
    ProjectLayers::Choices layerChoices() const {
        if (!ready() || !shared()) return {};
        auto choices = projectLayers.choices(state);
        if (live.localHidden) choices.hidden = *live.localHidden;
        return choices;
    }
    void snapshot(Json next, const ProjectLayers::Choices& previous = {}) {
        version = next.at("version");
        if (!next.contains("pins") && next.contains("live")) {
            if (ready() && shared() && sceneVersion == next.value("sceneVersion", int64_t{})) {
                readLive(next);
                if (tab == LegendView && legendDirty) {
                    refreshContext();
                    page = std::min(page, pages() - 1);
                }
            }
            return;
        }
        legendDirty = true;
        const bool switched = next.value("projectId", "") != state.value("projectId", "") ||
                              next.value("projectSession", int64_t{}) != state.value("projectSession", int64_t{});
        if (!photoKey.empty()) {
            if (switched || next.value("role", "") != state.value("role", "") ||
                (live.connected() && !next.contains("live")) ||
                state.value("photoVisit", int64_t{}) != next.value("photoVisit", int64_t{}) ||
                next.value("closedPhoto", "") == photoKey)
                closePhoto();
            else if (next.contains("photo") && next["photo"].value("key", "") == photoKey)
                photoStatus = next["photo"].value("status", "failed");
            else if (state.contains("photo") && state["photo"].value("key", "") == photoKey)
                closePhoto();
        }
        state = std::move(next);
        if ((site || siteBusy) && !localDemo()) {
            cancelSiteRequest();
            if (site)
                closeSite();
        }
        projects = state.value("projects", Json::array());
        if (!ready() || switched) {
            live = {};
            projectLayers = {};
            quickNote = 0;
            pendingDelete.clear();
            if (marking())
                clearTool();
        }
        auto target = projectLayers.target().id;
        bool changed = ready() && shared() && projectLayers.update(state.value("layers", Json::array()));
        if (ready() && previous.session)
            projectLayers.restore(state, previous);
        page = std::min(page, pages() - 1);
        people.clear();
        if (!ready()) {
            pins.clear();
            indexAnnotations();
            if (selection) {
                selection.reset();
                replaceInspection({inspectionPrompt()});
            }
            aimed.reset();
            inspectOnRelease.reset();
            if (tab == LegendView)
                section(Layers);
            reset();
            return;
        }
        refreshAnnotations(state.at("pins"), switched || changed);
        auto mark = removable(tab == Edit && page == editHerePage);
        if (!mark || deleteKey(*mark) != pendingDelete)
            pendingDelete.clear();
        readLive(state);
        if (!writable() || projectLayers.target().id != target) {
            quickNote = 0;
            if (marking()) {
                clearTool();
                notify("Layer or access changed · drawing cancelled");
            }
        }
        if (tab == LegendView) {
            refreshContext();
            page = std::min(page, pages() - 1);
        }
        if (notice.rfind("Saving", 0) == 0)
            notify(state.value("status", ""));
    }
    bool showLegend() const { return panels.layout.pinned && !menuOpen && showVectors(); }
    SurfaceKind mainSurface() const { return menuOpen ? SurfaceKind::Menu : SurfaceKind::Strip; }
    Quad display() const { return panels.surface(mainSurface()); }
    Quad legendDisplay() const { return panels.surface(SurfaceKind::Legend); }
    vector<Label> labels() const {
        vector<Label> list;
        if (!showVectors() || panelMode() == PanelMode::Modal)
            return list;
        int i = 0;
        for (const auto& p : people) {
            V center;
            if (!p.preview.empty())
                center = placement.world(p.preview.back()) + up * (table() ? .08f : .9f);
            else if (p.point)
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
            // Stack overlapping badges in head-relative projection. Pointers and strokes
            // remain at their actual ground positions, even when everyone picks one mark.
            const float depth = dot(dir, forward);
            const V right = cross(forward, up);
            const float x = dot(dir, right) / depth, width = size / depth;
            if (live.connected()) {
                for (size_t attempt = 0; attempt < list.size(); ++attempt) {
                    float lift = 0;
                    for (const auto& label : list) {
                        const auto other = label.surface.center - head;
                        const float z = dot(other, forward);
                        const float reach = (width + label.surface.right.length() / z) * .53f;
                        const float dy = (center.y - head.y) / depth - other.y / z;
                        if (std::abs(x - dot(other, right) / z) < reach && std::abs(dy) < reach * .24f)
                            lift = std::max(lift, (reach * .26f - dy) * depth);
                    }
                    if (lift == 0)
                        break;
                    center.y += lift;
                }
            }
            optional<V> leader;
            if (live.connected()) {
                if (!p.preview.empty())
                    leader = placement.world(p.preview.back());
                else if (p.point)
                    leader = placement.world(*p.point);
            }
            list.push_back({(p.preview.empty() ? "" : "Preview · ") + p.name, p.color,
                            {center, cross(dir.flat(), up) * size, up * (size * .22f)}, leader});
        }
        return list;
    }
    vector<Label> step(const Inputs& in, float dt) {
        handControlPressed = false;
        head = in.head;
        if (in.forward.planar() > .04f)
            forward = in.forward.flat();
        if (needsReset || in.reset)
            recenter();
        if (liveTable() && live.following)
            live.smooth(placement, dt, terrain);
        if (guideRequested && canShowGuide()) {
            guideRequested = false;
            panel();
            section(Guide);
        }
        if (panels.outOfReach(head, forward))
            centerPanels();
        dynamic.clear();
        pointers.clear();
        beginInspectionFrame();
        noticeDuration -= dt;
        if (in.back) {
            legendDirty = true;
            if (panels.adjusting())
                panels.cancel();
            else if (!photoKey.empty())
                closePhoto();
            else if (menuOpen && tab == LegendView)
                section(Layers);
            else if (menuOpen)
                panel();
            else if (aligning() || ((mode == Mode::Field || mode == Mode::Walk) &&
                                    (tool == Tool::Look || tool == Tool::Teleport)))
                returnToTable();
            else if (!draft.empty()) {
                draft.pop_back();
                cacheDraft();
            } else
                select(Tool::Look);
        }
        if ((in.menu || in.headAim) && aligning())
            recenter();
        else if (in.menu || in.headAim) {
            if (!in.headAim || !menuOpen)
                panel();
            if (in.headAim) {
                headAim = true;
                centerPanels();
            }
            page = std::min(page, pages() - 1);
            if (menuOpen && tool == Tool::Path) {
                section(Edit);
            }
        }
        const int captured = panels.source();
        const bool legendDrag = panels.movingLegend();
        if (captured >= 0)
            panels.update(in, menuOpen, headAim);
        else if (in.finish && tool == Tool::Path && draft.size() > 1)
            save();
        const Quad main = display();
        const auto focus = panelMode();
        const bool modal = focus == PanelMode::Modal;
        const auto floating = showLegend() ? optional<Quad>{legendDisplay()} : std::nullopt;
        const bool legendPaged = floating && keyPages() > 1;
        const int source = captured >= 0
                               ? captured
                               : in.pointingAt(
                                     main, focus, activePointer, [&](int key) { return enabled(key); },
                                     floating ? &*floating : nullptr, legendPaged);
        const bool looking = menuOpen && headAim;
        const bool hand = source >= LeftHand;
        const bool sameHand = hand && source == activePointer && !looking;
        optional<Ray> pointer;
        if (source >= 0) {
            activePointer = source;
            useHands = hand;
            pointer = in.pointers[source].ray;
        }
        if (looking)
            pointer = Ray{head, in.forward.unit()};
        bool click = captured < 0 && source >= 0 && in.pointers[source].click && !in.menu && !in.headAim &&
                     !in.back && !in.reset;
        // The strip is painted on top if the user overlaps the two panels.
        // A held handle keeps its own plane even when it crosses that strip.
        auto uv = pointer ? main.target(*pointer) : optional<V>{};
        const auto onKey = pointer && floating && (!uv || legendDrag)
                               ? floating->target(*pointer) : optional<V>{};
        const bool atLegend = floating && (captured >= 0 ? legendDrag : onKey.has_value());
        const Quad& surface = atLegend ? *floating : main;
        if (atLegend)
            uv = onKey;
        const int key = atLegend ? (uv ? legendAt(*uv) : -1) : controlAt(uv, click && sameHand);
        hover = dockHover = legendHover = -1;
        const auto& left = in.pointers[LeftHand];
        const auto& right = in.pointers[RightHand];
        const bool bothHeld = left.held && right.held;
        const bool canGrab = table() && ready() && !modal && tool == Tool::Look;
        // A press on panel text is consumed too. Test before suppressing
        // simultaneous clicks so a pair starting on Details cannot grab the
        // land behind it. A second pinch joining a map grip can cross the UI.
        const bool panelPress = click && uv && (!hand || !bothHeld || (left.click && right.click));
        if (hand && canGrab && (bothHeld || (tabletopGesture.untilRelease() && in.pointers[source].held)))
            click = false;
        const bool handlePress = click && (key == MovePanel || key == SizePanel);
        const bool adjusting = captured >= 0 || handlePress;
        const bool allowGesture = canGrab && !in.menu && !in.headAim && !in.back && !in.reset &&
                                  !in.pointers[LeftTouch].click && !in.pointers[RightTouch].click &&
                                  !adjusting && !panelPress;
        const bool moving = tabletopGesture.update(in, allowGesture, dt, span(), placement);
        if (moving)
            independent();
        if (!allowGesture || tabletopGesture.untilRelease() || !in.pointers[inspectionHand].ray)
            inspectOnRelease.reset();
        if (table() && !modal && !moving && !adjusting && !panelPress) {
            auto axis = [](float s) { return std::abs(s) < .16f ? 0.f : s; };
            if (axis(in.turn) || axis(in.zoom) || axis(in.east) || axis(in.north))
                independent();
            placement.yaw += axis(in.turn) * dt;
            if (axis(in.zoom))
                placement.scale = std::clamp(placement.scale * std::exp(axis(in.zoom) * dt),
                                             .3f / span(), 7.5f / span());
            placement.anchor = placement.anchor +
                               (cross(forward, up) * axis(in.east) + forward * axis(in.north)) * dt * .58f;
        }
        if (table() && ready() && !moving) {
            V offset = placement.anchor - head;
            if (offset.planar() > 3.0f)
                placement.anchor = head + offset.flat() * 3.0f + up * offset.y;
        }
        optional<V> liveAim;
        if (pointer) {
            Ray ray = *pointer;
            click = click && !(allowGesture && hand && tabletopGesture.untilRelease());
            if (handlePress) {
                panels.begin(source, key, atLegend ? SurfaceKind::Legend : mainSurface(), ray.at(uv->z));
                handControlPressed = hand;
                click = false;
            }
            const bool ui = modal || uv || captured >= 0;
            V end = ray.at(1.85f);
            bool hit = false;
            if (panels.adjusting()) {
                (atLegend ? legendHover : menuOpen ? hover : dockHover) = panels.handle();
                if (auto plane = surface.project(ray))
                    end = ray.at(plane->z);
                hit = true;
            } else if (uv && atLegend) {
                end = ray.at(uv->z);
                hit = legendEnabled(key, legendPaged);
                legendHover = hit ? key : -1;
                if (click && hit) {
                    handControlPressed = hand;
                    if (key == ToggleLegend)
                        panels.layout.pinned = false;
                    else
                        pinnedPage = (pinnedPage + (key == 26 ? -1 : 1) + keyPages()) % keyPages();
                }
            } else if (uv && !menuOpen) {
                dockHover = enabled(key) ? key : -1;
                hit = dockHover >= 0;
                end = ray.at(uv->z);
                if (click && hit) {
                    handControlPressed = hand;
                    if (dockHover == 0) {
                        panel();
                        if (tool == Tool::Path)
                            section(Edit);
                    } else if (dockHover == 1)
                        recenter();
                    else if (dockHover == ToggleLegend)
                        panels.layout.pinned = !panels.layout.pinned;
                    else
                        switchTable(!passthrough());
                }
            } else if (modal || uv) {
                if (auto plane = surface.project(ray))
                    end = ray.at(std::min(plane->z, 4.f));
                if (uv) {
                    if (click)
                        menu();
                    hover = enabled(key) ? key : -1;
                    hit = hover >= 0;
                    if (click && hit) {
                        handControlPressed = hand;
                        button(hover);
                    }
                }
            } else if (aligning()) {
                float y = mode == Mode::AlignA ? 0 : (flagB->y - flagA->y) * metres;
                if (auto p = ray.plane(y, 26.f)) {
                    end = *p;
                    hit = true;
                    if (click)
                        calibrate(*p);
                }
            } else if (ready() && !site) {
                if (auto p = terrain.intersect(placement.local(ray))) {
                    end = placement.world(*p);
                    liveAim = *p;
                    hit = true;
                    if (!adjusting && !tabletopGesture.untilRelease())
                        aimInspection(*p);
                    if (click && allowGesture && hand && in.pointers[source].held) {
                        // Either hand can start a grab. An ordinary pinch still
                        // inspects the original point when the finger opens.
                        inspectOnRelease = *p;
                        inspectionHand = source;
                    } else if (click)
                        choose(*p);
                    if (!draft.empty())
                        preview(*p);
                }
            }
            if (!looking)
                pointers.push_back({ray.start, end, hit ? aqua : white, 2.4f});
            if (ui)
                cursor(pointers, end, surface.right.unit(), surface.top.unit(),
                       (end - head).length() * .009f, hit ? aqua : white);
            else {
                V right = cross(forward, up) * (.005f * (end - ray.start).length());
                pointers.push_back({end - right, end + right, hit ? gold : white, 7});
            }
        }
        if (!looking && hand) {
            // Both pointers stay visible. Only the pinching hand dispatches an
            // action. The second ray cannot edit, calibrate or send a team cursor.
            auto& other = in.pointers[source == LeftHand ? RightHand : LeftHand];
            if (other.ray) {
                Ray ray = *other.ray;
                V end = ray.at(1.85f);
                if (auto uv = main.target(ray))
                    end = ray.at(uv->z);
                else if (auto legendHit = floating ? floating->target(ray) : optional<V>{})
                    end = ray.at(legendHit->z);
                else if (modal) {
                    if (auto plane = surface.project(ray))
                        end = ray.at(std::min(plane->z, 4.f));
                } else if (aligning()) {
                    float y = mode == Mode::AlignA ? 0 : (flagB->y - flagA->y) * metres;
                    end = ray.plane(y, 26.f).value_or(end);
                } else if (ready() && !site) {
                    if (auto p = terrain.intersect(placement.local(ray)))
                        end = placement.world(*p);
                }
                V color = other.grip ? gold : V{.58f, .81f, 1};
                pointers.push_back({ray.start, end, color, 2});
                cursor(pointers, end, cross(forward, up), up, (end - head).length() * .008f, color);
            }
        }
        if (inspectOnRelease && !in.pointers[inspectionHand].held) {
            const V selected = *inspectOnRelease;
            inspectOnRelease.reset();
            choose(selected);
        }
        if (moving) {
            V a = *in.pointers[LeftHand].grip, b = *in.pointers[RightHand].grip;
            pointers.push_back({a, b, gold, 3});
            for (V point : {a, b})
                cursor(pointers, point, cross(forward, up), up, .012f, gold);
            hover = dockHover = legendHover = -1;
            noticeDuration = 0;
        }
        liveMotion(dt, liveAim);
        if (mode == Mode::AlignB)
            flag(dynamic, realA, gold, .3f);
        if (showMarks()) {
            float size = table() ? .062f : .8f;
            if (flagA && (tool == Tool::ConfirmFlags || mode == Mode::Field))
                flag(dynamic, placement.world(*flagA), gold, size);
            if (flagB && (tool == Tool::ConfirmFlags || mode == Mode::Field))
                flag(dynamic, placement.world(*flagB), aqua, size);
            if (candidate)
                flag(dynamic, placement.world(*candidate), gold, size);
            for (auto& layer : layers)
                if (layer.visible && tool != Tool::ConfirmFlags)
                    for (const auto& marker : layer.markers)
                        flag(dynamic, placement.world(marker.point), rgb(marker.color), size);
            for (const auto& mark : marks)
                if (mark.flag)
                    flag(dynamic, placement.world(*mark.flag), mark.color, size);
            for (V p : draft)
                flag(dynamic, placement.world(p), gold, size);
            for (const auto& [a, b] : draftLines)
                dynamic.push_back({placement.world(a), placement.world(b), gold, 4});
            for (const auto& peer : people) {
                if (peer.point) {
                    V at = placement.world(*peer.point);
                    if (live.connected())
                        cursor(dynamic, at, cross(forward, up), up, table() ? .014f : .18f, rgb(peer.color));
                    else
                        flag(dynamic, at, rgb(peer.color), table() ? .14f : 1.55f);
                }
                const auto& path = peer.preview;
                auto tint = rgb(peer.color) * .6f + white * .4f;
                if (!path.empty()) {
                    cursor(dynamic, placement.world(path.back()), cross(forward, up), up, size * .1f, tint);
                    for (size_t i = 1; i < path.size(); ++i)
                        dynamic.push_back({placement.world(path[i-1]), placement.world(path[i]), tint, 2});
                }
            }
        }
        auto badges = labels();
        for (const auto& label : badges)
            if (label.leader)
                dynamic.push_back({*label.leader, label.surface.center, rgb(label.color), 1.5f});
        drawInspection();
        if (showFlow())
            flow.tick(dt);
        else if (flow.layer >= 0 && !layers[flow.layer].visible) {
            flow.pick.reset();
            if (tool == Tool::Runoff)
                clearTool();
        }
        // Leaving the import screen invalidates the user's selection, even if
        // they return before decoding finishes. An Android picker pause alone
        // leaves the page open and must not cancel a valid result.
        if (siteBusy && !sitePageOpen())
            cancelSiteRequest();
        if (!photoKey.empty() && !photoCount())
            closePhoto();
        if (menuOpen)
            menu();
        else {
            headAim = false;
            hint(in.pointers[LeftHand].ray && in.pointers[RightHand].ray);
        }
        pinnedKey();
        if (!asking()) {
            speechPending = false;
            startVoice = false;
        }
        return badges;
    }
};
} // namespace land

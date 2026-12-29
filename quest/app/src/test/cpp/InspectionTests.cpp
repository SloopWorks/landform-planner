#include "World.hpp"
#include <cassert>
using namespace land;

static Json scene() {
    return Json::parse(R"({
        "sceneVersion":1,"title":"Fixture","width":20,"height":20,"cols":2,"rows":2,
        "terrainNote":"Synthetic flat grid","elevations":[37,37,37,37],
        "layers":[
          {"id":"roads","title":"Roads","visible":true,"note":"Mapped centerlines.",
           "paths":[{"label":"Alder Way","points":[[1,8,37],[10,8,37],[16,8,37]]},
                    {"label":"Alder Way","points":[[1,17,37],[10,17,37]]}],
           "pins":[{"label":"Gate","point":[4,8,37]}]},
          {"id":"example","title":"Hidden","visible":false,
           "paths":[],"pins":[{"label":"Secret","point":[9,8,37]}]}]
    })");
}
static Json room() {
    return Json::parse(R"({
        "version":1,"sceneVersion":1,"role":"viewer","projectId":"fixture","people":[],
        "pins":[{"id":"one","label":"Fence","author":"Avery","points":[[6,3,37],[13,3,37]]},
                {"id":"two","label":"Bench","author":"Sam","points":[[16,14,37]]}]
    })");
}
static Inputs home() {
    Inputs in;
    in.head = {0, 1.6f, 0};
    in.forward = {0, 0, -1};
    return in;
}
static void start(World& w, const Json& data) {
    w.load(data);
    w.snapshot(room());
    w.step(home(), .014f);
}
static Inputs aim(V target, Source source, bool click) {
    auto in = home();
    auto& pointer = in.pointers[source];
    const bool left = source == LeftTouch || source == LeftHand;
    const V origin = in.head + V{left ? -.2f : .2f, -.35f, -.48f};
    pointer.ray = Ray{origin, (target - origin).unit()};
    pointer.click = pointer.held = click;
    if (click && source >= LeftHand)
        pointer.grip = origin;
    return in;
}
static V onControl(const World& w, int key) {
    auto q = w.display();
    auto box = control(key);
    return q.center + q.right * ((box.x + box.w * .5f) / panelPixels.w - .5f) +
           q.top * (.5f - (box.y + box.h * .5f) / panelPixels.h);
}
static void button(World& w, int key) {
    w.step(aim(onControl(w, key), RightTouch, true), .014f);
}
static int strokes(const World& w, V color, float width) {
    return std::count_if(w.dynamic.begin(), w.dynamic.end(), [&](const auto& line) {
        return line.width == width && (line.color - color).length() < .001f;
    });
}

static void pathsAndMarkers() {
    World w(true, true);
    start(w, scene());
    const auto road = w.placement.world({9, 37, 8});
    w.step(aim(road, LeftTouch, false), .014f);
    assert(w.hud["hint"] == "Roads · Alder Way");
    assert(strokes(w, gold, 5) == 2); // No bridge to the second path with the same label.
    w.step(aim(road, LeftTouch, true), .014f);
    assert(w.hud["tab"] == Details && w.hud["headline"] == "Roads · Alder Way");
    auto story = w.hud["story"].get<string>();
    assert(story.find("37 ft") != string::npos && story.find("9 ft east, 8 ft south") != string::npos);
    assert(story.find("3 vertices") != string::npos);
    button(w, 27);
    assert(w.hud["story"] == "Horizontal length 15 ft\nVertex elevations 37 ft – 37 ft\nRelief along line 0 ft");
    button(w, 27);
    assert(w.hud["story"] == "Mapped centerlines.");
    button(w, 27);
    assert(w.hud["story"] == "Synthetic flat grid");
    button(w, 25);
    w.step(home(), .014f);
    assert(w.hud.contains("hint") && strokes(w, aqua, 5) == 2);

    // A marker at the same point wins over the underlying line.
    const auto gate = w.placement.world({4.04f, 37, 8});
    w.step(aim(gate, RightHand, false), .014f);
    assert(w.hud["hint"] == "Roads · Gate");
    assert(strokes(w, gold, 3) >= 16 && strokes(w, gold, 5) == 0);
    w.step(aim(gate, RightHand, true), .014f);
    assert(w.hud.contains("hint"));
    w.step(aim(road, RightHand, false), .014f); // Pinch drift should preserve the original hit.
    assert(w.hud["tab"] == Details && w.hud["headline"] == "Roads · Gate");
    button(w, 30);
    w.layers[0].visible = false;
    w.step(aim(road, RightTouch, true), .014f);
    assert(w.hud["headline"] == "Terrain" && w.outbox.empty());
}

static void switchSelections(bool passthrough) {
    World w(passthrough, true);
    start(w, scene());
    const V road = w.placement.world({9, 37, 8});
    const V gate = w.placement.world({4, 37, 8});
    const V bench = w.placement.world({16, 37, 14});
    w.step(aim(gate, LeftTouch, true), .014f);
    button(w, 27);
    const auto story = w.hud["story"];
    const auto panel = w.display();

    // The map previews the new target while the current reading stays put.
    // Even a controller parked on Close must not take over from the hand.
    auto hover = aim(road, RightHand, false);
    hover.pointers[LeftTouch] = aim(onControl(w, 30), LeftTouch, false).pointers[LeftTouch];
    w.step(hover, .014f);
    assert(w.hud["story"] == story && w.hud["page"] == 2 && w.hud["hover"] == -1);
    assert(strokes(w, gold, 5) == 2);
    w.step(aim(road, RightHand, true), .014f);
    assert(w.hud["story"] == story);
    w.step(aim(road, RightHand, false), .014f);
    assert(w.hud["tab"] == Details && w.hud["page"] == 1 && w.hud["headline"] == "Roads · Alder Way");
    w.step(aim(bench, RightTouch, true), .014f);
    assert(w.hud["headline"] == "Pin · Bench");
    w.step(aim(gate, LeftTouch, true), .014f);
    assert(w.hud["headline"] == "Roads · Gate" && (w.display().center - panel.center).length() < .001f);

    // Begin an inspection, then add the second hand over the panel.
    // The gesture must neither change the selection nor activate Close.
    w.step(aim(road, LeftHand, true), .014f);
    auto grip = aim(road, LeftHand, true);
    grip.pointers[LeftHand].click = false;
    grip.pointers[RightHand] = aim(onControl(w, 30), RightHand, true).pointers[RightHand];
    w.step(grip, .014f);
    assert(w.holdingTable());
    const auto initial = w.placement;
    grip.pointers[RightHand].click = false;
    for (auto side : {LeftHand, RightHand})
        grip.pointers[side].grip = V{0, 1.25f, -.78f} + V{side == LeftHand ? -.3f : .3f, 0, 0}.spin(.5f);
    for (int i = 0; i < 30; ++i)
        w.step(grip, .014f);
    grip.pointers[RightHand] = {};
    w.step(grip, .014f);
    w.step(home(), .014f);
    assert(w.hud["headline"] == "Roads · Gate" && !w.holdingTable());
    assert(std::abs(w.placement.anchor.z - initial.anchor.z + .3f) < .001f);
    assert(std::abs(w.placement.yaw - .5f) < .001f &&
           std::abs(w.placement.scale / initial.scale - 1.5f) < .001f);
    assert((w.display().center - panel.center).length() < .001f);
    auto stick = home();
    stick.north = 1;
    w.step(stick, .014f);
    assert(w.placement.anchor.z < initial.anchor.z - .3f);
    w.step(aim(w.placement.world({9, 37, 8}), RightTouch, true), .014f);
    assert(w.hud["headline"] == "Roads · Alder Way" && w.outbox.empty());

    // A lost pinch cannot replace the selection after tracking resumes.
    w.step(aim(w.placement.world({16, 37, 14}), LeftHand, true), .014f);
    w.step(home(), .014f);
    w.step(aim(w.placement.world({16, 37, 14}), LeftHand, false), .014f);
    assert(w.hud["headline"] == "Roads · Alder Way");
    button(w, 11);
    w.step(aim(w.placement.anchor, RightTouch, true), .014f);
    assert(w.hud["tab"] == Layers && w.outbox.empty());
}

static void panelShieldsTerrain() {
    World w(true, true);
    start(w, scene());
    w.step(aim(w.placement.world({9, 37, 8}), RightTouch, true), .014f);
    auto layout = w.layout();
    layout.panel.y = -.60f;
    w.restoreLayout(layout);
    w.placement.anchor.z = -2.75f;
    const auto before = w.placement.transform().m;
    const V behind = w.placement.world({4, 37, 8});
    auto input = aim(behind, RightHand, true);
    const auto ray = *input.pointers[RightHand].ray;
    assert(w.display().target(ray) && w.terrain.intersect(w.placement.local(ray)));
    w.step(input, .014f);
    assert(w.hud["hover"] == -1); // Noninteractive body text over the gate.
    input.pointers[RightHand].click = false;
    input.pointers[LeftHand] = aim(behind, LeftHand, true).pointers[LeftHand];
    w.step(input, .014f);
    assert(!w.holdingTable());
    w.step(home(), .014f);
    // The same pair can also start in a single input frame.
    input.pointers[RightHand].click = true;
    w.step(input, .014f);
    input.pointers[RightHand].click = input.pointers[LeftHand].click = false;
    for (auto side : {LeftHand, RightHand})
        input.pointers[side].grip->z -= .2f;
    w.step(input, .014f);
    assert(!w.holdingTable());
    w.step(home(), .014f);
    assert(w.placement.transform().m == before && w.hud["headline"] == "Roads · Alder Way");
    // An active panel handle owns its ray outside the rectangle as well.
    auto drag = aim(onControl(w, MovePanel), RightHand, true);
    w.step(drag, .014f);
    auto move = aim(onControl(w, MovePanel) + V{.18f, .72f, 0}, RightHand, true);
    move.pointers[RightHand].click = false;
    w.step(move, .014f);
    w.step(aim(behind, RightHand, false), .014f);
    assert(!w.display().target(ray) && w.hud["headline"] == "Roads · Alder Way");
    w.step(aim(behind, RightTouch, true), .014f);
    assert(w.hud["headline"] == "Roads · Gate");
    auto head = aim(w.placement.anchor, RightHand, true);
    head.forward = (w.placement.anchor - head.head).unit();
    head.headAim = true;
    w.step(head, .014f);
    head.headAim = false;
    w.step(head, .014f);
    assert(w.hud["headAim"] == true && w.hud["headline"] == "Roads · Gate" && w.outbox.empty());
}

static void overlappingMarks() {
    World w(true, true);
    auto data = scene();
    data["layers"][0]["pins"][0]["point"] = {16, 14, 37};
    start(w, data);
    auto mark = w.placement.world({16, 37, 14});
    w.step(aim(mark, RightTouch, true), .014f);
    assert(w.hud["headline"] == "Pin · Bench");
    button(w, 27);
    assert(w.hud["story"] == "Marked by Sam");
}

static void snappedLocation() {
    World w(true, true);
    auto data = scene();
    // A small offset from the ray crosses a rounded-foot boundary. The mark
    // also sits above the flat terrain. Report ground under the ring.
    data["layers"][0]["pins"][0]["point"] = {4.52, 10, 37.15};
    start(w, data);
    w.step(aim(w.placement.world({4.45f, 37, 10}), RightTouch, true), .014f);
    assert(w.hud["headline"] == "Roads · Gate");
    auto story = w.hud["story"].get<string>();
    assert(story.find("37 ft") != string::npos && story.find("5 ft east, 10 ft south") != string::npos);
}

static void roomChanges() {
    World w(false, false);
    start(w, scene());
    assert(strokes(w, rgb(argb("")), 4) == 0); // Saved paths never enter the frame stream.
    auto path = w.placement.world({10, 37, 3});
    w.step(aim(path, RightTouch, false), .014f);
    assert(strokes(w, gold, 5) == 1);
    w.step(aim(path, RightTouch, true), .014f);
    assert(w.hud["headline"] == "Path · Fence");
    button(w, 27);
    assert(w.hud["story"].get<string>().find("Horizontal length 7 ft") != string::npos);
    button(w, 27);
    assert(w.hud["story"] == "Marked by Avery");
    button(w, 30);
    auto pin = w.placement.world({16, 37, 14});
    w.step(aim(pin, LeftTouch, true), .014f);
    assert(w.hud["headline"] == "Pin · Bench");
    w.snapshot(room());
    w.step(home(), .014f);
    assert(w.hud["headline"] == "Pin · Bench");
    auto next = room();
    next["pins"].erase(0);
    w.snapshot(next);
    assert(w.takeAnnotationPaths().value().empty());
    w.step(home(), .014f);
    assert(w.hud["headline"] == "Pin · Bench");
    button(w, 27);
    assert(w.hud["story"] == "Marked by Sam");
    next["pins"].clear();
    w.snapshot(next);
    w.step(home(), .014f);
    assert(w.hud["headline"] == "Inspect the terrain");
    button(w, 12);
    assert(!w.hud["cells"][0]["enabled"].get<bool>() && w.outbox.empty());
    next["sceneVersion"] = 2;
    w.snapshot(next);
    w.step(aim(path, RightTouch, true), .014f);
    assert(!w.showVectors() && w.hud.contains("hint") && w.outbox.empty());
}

static void savedPaths() {
    World w(true, true);
    auto data = scene();
    data["layers"].clear();
    start(w, data);
    auto paths = w.takeAnnotationPaths().value();
    assert(paths.size() == 1 && paths[0].width == 4);
    assert((paths[0].start - V{6, 37, 3}).length() < .001f);
    assert((paths[0].end - V{13, 37, 3}).length() < .001f);
    assert(strokes(w, paths[0].color, 3) == 2); // Start flag and Bench remain dynamic.
    w.placement.yaw = .3f;
    w.placement.scale *= 1.2f;
    w.placement.exaggeration = 2.f;
    auto next = room();
    next["people"] = {{{"name", "Peer"}, {"point", {1, 1, 37}}}};
    w.snapshot(next);
    w.step(home(), .014f);
    assert(!w.takeAnnotationPaths() && w.showMarks());
    assert((w.dynamic.front().start - w.placement.world(paths[0].start)).length() < .0001f);
    // The stereo views must put cached endpoints at the same locations as
    // their dynamic flags, even after rotating and scaling the tabletop.
    for (float eye : {-.032f, .032f}) {
        auto view = Matrix::view({eye, 1.6f, 0}, {1, 0, 0}, up, {0, 0, 1});
        auto pose = (view * w.placement.transform()).m;
        V p = paths[0].start;
        V point{pose[0] * p.x + pose[4] * p.y + pose[8] * p.z + pose[12],
                pose[1] * p.x + pose[5] * p.y + pose[9] * p.z + pose[13],
                pose[2] * p.x + pose[6] * p.y + pose[10] * p.z + pose[14]};
        assert((point + V{eye, 1.6f, 0} - w.placement.world(p)).length() < .0001f);
    }
    next["pins"][0]["points"] = {{5, 3, 37}, {15, 3, 37}};
    w.snapshot(next);
    assert(w.takeAnnotationPaths().value().front().start.x == 5);
    next["sceneVersion"] = 2;
    w.snapshot(next);
    assert(!w.showMarks() && w.takeAnnotationPaths().value().empty());
    data["sceneVersion"] = 2;
    data["elevations"] = {42, 42, 42, 42};
    w.load(data);
    w.snapshot(next);
    assert(w.takeAnnotationPaths().value().front().start.y == 42);
}

static void denseSavedPaths() {
    World w(true, true);
    auto data = scene(), next = room();
    data["layers"].clear();
    data["width"] = data["height"] = 512;
    data["cols"] = data["rows"] = 193;
    data["elevations"] = vector<float>(193 * 193, 37);
    next["pins"].clear();
    for (int i = 0; i < 100; ++i) {
        auto points = Json::array();
        for (int j = 0; j < 256; ++j)
            points.push_back({.5f + j * 2, .25f + i * 5, 37});
        next["pins"].push_back({{"id", to_string(i)}, {"points", std::move(points)}});
    }
    w.load(data);
    w.snapshot(next);
    const auto count = w.takeAnnotationPaths().value().size();
    assert(count > 25500 && count <= 25500 + MarkGeometry::detailBudget);
    w.snapshot(next);
    for (int i = 0; i < 20; ++i) {
        w.step(home(), .014f);
        w.placement.yaw += .01f;
        assert(!w.takeAnnotationPaths() && w.dynamic.size() == 300);
    }
}

static Json layeredRoom() {
    auto next = room();
    next["layers"] = Json::parse(R"([{"id":"park","name":"East park","author":"Jo"}])");
    auto& bench = next["pins"][1];
    bench["layerId"] = "park";
    bench["note"] = "Check **shade**";
    bench["attachments"] = {"image", "video", "link"};
    bench["version"] = 3;
    return next;
}

static void layerInspection() {
    World w(true, true);
    start(w, scene());
    auto next = layeredRoom();
    w.snapshot(next);
    const auto bench = w.placement.world({16, 37, 14});
    const auto fence = w.placement.world({10, 37, 3});
    w.step(aim(fence, RightTouch, false), .014f);
    assert(w.hud["hint"] == "Path · Fence");
    w.step(aim(bench, LeftTouch, true), .014f);
    assert(w.hud["headline"] == "Pin · Bench" && w.hud["cells"][4]["text"] == "Project layers");
    button(w, 27);
    assert(w.hud["story"].get<string>().starts_with("Ground elevation 37 ft"));
    button(w, 27);
    assert(w.hud["story"] == "Marked by Sam");
    button(w, 27);
    assert(w.hud["story"] == "East park\nCreated by Jo");
    auto content = notePages("## Planting\n- Verify *shade*\n- 2 * 3", "Note");
    assert(content[0].text == "Planting\n• Verify shade\n• 2 * 3");
    button(w, 27);
    assert(w.hud["story"].get<string>().find("1 photo · 1 video · 1 link") != string::npos);
    assert(w.hud["story"].get<string>().find("Edit on the web") != string::npos);
    button(w, 24);
    assert(w.hud["tab"] == Edit && w.hud["page"] == projectLayerPage);
    assert(w.hud["cells"][2]["text"] == "Hide · East park" && !w.hud["cells"][3]["enabled"]);
    button(w, 22);
    assert(w.hud["cells"][2]["text"] == "Show · East park");
    w.snapshot(next);
    button(w, 30);
    w.step(aim(bench, LeftTouch, false), .014f);
    assert(w.hud["hint"] != "Pin · Bench");
    w.step(aim(fence, RightTouch, false), .014f);
    assert(w.hud["hint"] == "Path · Fence");
    auto open = home();
    open.menu = true;
    w.step(open, .014f);
    button(w, 11);
    button(w, 26);
    assert(w.hud["cells"][2]["text"] == "Show · East park");
    button(w, 24);
    button(w, 30);
    w.step(aim(bench, LeftTouch, true), .014f);
    assert(w.hud["headline"] == "Pin · Bench");
    next["pins"][1]["note"] = "Revised";
    w.snapshot(next);
    w.step(home(), .014f);
    assert(w.hud["headline"] == "Inspect the terrain" && w.outbox.empty());
}

static void richDetails() {
    World w(false, true);
    start(w, scene());
    auto next = layeredRoom();
    auto& pin = next["pins"][1];
    pin["photos"] = 2;
    pin["note"] = "**After the next rain**\n- Check the inlet for debris\n- Photograph the outlet from the path";
    w.snapshot(next);
    auto bench = w.placement.world({16, 37, 14});
    w.step(aim(bench, RightTouch, true), .014f);
    assert(w.outbox.empty() && w.hud["cells"][5]["text"] == "View photo");
    assert(w.hud["noteLines"].size() == 3 && w.hud["noteLines"][0][0]["style"] == "bold");
    assert(w.hud["noteLines"][1][0]["text"].get<string>().starts_with("• "));
    button(w, 25);
    auto request = w.outbox.back();
    assert(request["op"] == "photo" && request["id"] == "two" && request["index"] == 0);
    assert(request["version"] == 3 && !request.contains("fileId"));
    next["photo"] = {{"key", request["key"]}, {"status", "ready"}};
    w.snapshot(next);
    w.step(home(), .014f);
    assert(w.hud["photoKey"] == request["key"] && w.hud["photoStatus"] == "ready");
    assert(w.hud["cells"][4]["text"] == "Close photo");
    button(w, 27);
    assert(w.outbox.back()["index"] == 1 && w.outbox.back()["key"] != request["key"]);
    w.step(aim(w.placement.world({10, 37, 3}), LeftTouch, true), .014f);
    assert(!w.hud.contains("photoKey") && w.outbox.back()["op"] == "closePhoto");
    w.snapshot(next);
    w.step(home(), .014f);
    assert(!w.hud.contains("photoKey") && w.hud["headline"] == "Path · Fence");
    w.step(aim(bench, LeftTouch, true), .014f);
    button(w, 25);
    w.interrupt();
    w.step(home(), .014f);
    assert(!w.hud.contains("photoKey") && w.outbox.back()["op"] == "closePhoto");
    button(w, 25);
    pin["version"] = 4;
    w.snapshot(next);
    w.step(home(), .014f);
    assert(!w.hud.contains("photoKey") && w.outbox.back()["op"] == "closePhoto");
    pin["note"] = "## Water\n" + std::string(480, 'a') + "\nLast line";
    w.snapshot(next);
    w.step(aim(bench, RightTouch, true), .014f);
    assert(w.hud["noteLines"][0][0]["style"] == "heading");
    int pages = 0;
    string all;
    while (w.hud.contains("noteLines")) {
        assert(w.hud["title"].get<string>().find("Bench") != string::npos);
        assert(w.hud["noteLines"].size() <= 4);
        all += w.hud["story"].get<string>();
        assert(++pages < 30);
        button(w, 27);
    }
    assert(pages > 2 && std::count(all.begin(), all.end(), 'a') >= 480);
    assert(all.find("Last line") != string::npos);
}

static void interruptedPhoto() {
    for (bool ready : {false, true}) {
        World w(false, true);
        start(w, scene());
        auto next = layeredRoom();
        next["pins"][1]["photos"] = 1;
        w.snapshot(next);
        w.step(aim(w.placement.world({16, 37, 14}), RightTouch, true), .014f);
        button(w, 25);
        const auto key = w.outbox.back()["key"];
        next["photo"] = {{"key", key}, {"status", "ready"}};
        if (ready) {
            w.snapshot(next);
            w.step(home(), .014f);
        }
        assert(w.hud["photoStatus"] == (ready ? "ready" : "loading"));
        Json cached = w.hud;
        bool request = true, texture = true;
        w.interruptPanel(cached, [&] { request = false; }, [&] { texture = false; });
        assert(!request && !texture && cached.empty() && !w.hud.contains("photoKey"));
        // A completion arrives before the next frame. No step or Activity pause.
        w.snapshot(next);
        assert(cached.empty() && !w.hud.contains("photoKey"));
        w.step(home(), .014f);
        assert(!w.hud.contains("photoKey"));
    }
}

static void lostPhotoBeforeLoading() {
    World w(false, true);
    start(w, scene());
    auto next = layeredRoom();
    next["pins"][1]["photos"] = 1;
    w.snapshot(next);
    w.snapshot({{"version", 2}, {"sceneVersion", next.at("sceneVersion")},
                {"people", Json::array()}, {"live", {{"self", "watch"}}}});
    w.step(aim(w.placement.world({16, 37, 14}), RightTouch, true), .014f);
    button(w, 25);
    assert(w.hud["photoStatus"] == "loading");
    // The only retained full frame is the disconnect, without a loading reply.
    next["version"] = 4;
    w.snapshot(next);
    w.step(home(), .014f);
    assert(!w.hud.contains("photoKey"));
    button(w, 25);
    next["closedPhoto"] = w.outbox.back()["key"];
    w.snapshot(next);
    w.step(home(), .014f);
    assert(!w.hud.contains("photoKey"));
}

static void temporaryLayerMatch() {
    World w(true, true);
    auto next = layeredRoom();
    next["role"] = "editor";
    next["projectSession"] = 1;
    next["live"] = Json::parse(R"({"self":"watch","presenter":"lead","epoch":"one","name":"Sam",
        "view":{"x":10,"y":10,"yaw":0,"zoom":1,"relief":1.5,"hidden":[]}})");
    w.load(scene());
    w.snapshot(next);
    w.step(home(), .014f);
    auto open = home();
    open.menu = true;
    w.step(open, .014f);
    button(w, 12);
    button(w, 26);
    button(w, 22); // Hide East park locally.
    button(w, 13);
    button(w, 20); // Follow.
    button(w, 21); // Match the presenter, who shows East park.
    for (int i = 0; i < 50; ++i)
        w.step(home(), .02f);
    button(w, 10);
    assert(w.hud["cells"][5]["text"] == "Relief   ×1.5");
    button(w, 30);
    w.step(aim(w.placement.world({16, 37, 14}), RightTouch, true), .014f);
    assert(w.hud["headline"] == "Pin · Bench");
    button(w, 13);
    button(w, 22); // Focus selection while restoring local choices hides the selected pin.
    assert((w.placement.origin - V{16, 37, 14}).length() < .001f);
    assert(w.layerChoices().hidden == vector<string>{"park"});
    w.step(open, .014f);
    button(w, 13);
    assert(!w.hud["cells"][2]["enabled"].get<bool>());
    button(w, 20);
    button(w, 21);
    button(w, 12);
    button(w, 26);
    assert(w.hud["cells"][2]["text"] == "Hide · East park");
    button(w, 22); // Obey the visible Hide action even though locally hidden already.
    assert(w.hud["cells"][2]["text"] == "Show · East park");
    assert(w.layerChoices().hidden == vector<string>{"park"});

    button(w, 20); // General, the editing destination, is also hidden locally.
    button(w, 13);
    button(w, 21); // Presenter's matched layers now include General again.
    button(w, 12);
    assert(!w.hud["cells"][0]["enabled"].get<bool>() && !w.hud["cells"][1]["enabled"].get<bool>());
    assert(w.hud["sub"].get<string>().find("Use for marks") != string::npos);
    button(w, 26);
    assert(w.hud["cells"][1]["text"] == "Use for marks");
    button(w, 21); // Explicitly show General locally and keep it as the destination.
    assert(w.hud["cells"][0]["enabled"].get<bool>() && w.hud["cells"][1]["enabled"].get<bool>());
    assert(w.layerChoices().hidden == vector<string>{"park"} && w.layerChoices().target.empty());
}

static void revisionChoices() {
    World w(true, true);
    auto next = layeredRoom();
    next["role"] = "editor";
    next["projectSession"] = 1;
    w.load(scene());
    w.snapshot(next);
    w.step(home(), .014f);
    auto open = home();
    open.menu = true;
    w.step(open, .014f);
    button(w, 12);
    button(w, 26);
    button(w, 20); // Hide General.
    assert(!w.showMarks() && w.takeAnnotationPaths().value().empty());
    button(w, 23); // Target East park.
    assert(!w.takeAnnotationPaths()); // No visibility change.
    button(w, 21);
    w.step(aim(w.placement.anchor, LeftTouch, true), .014f);
    const auto choices = w.layerChoices();
    assert(choices.target == "park" && choices.hidden == vector<string>{""});

    // The renderer destroys World while a replacement scene loads. Only
    // switches and target cross it, and the new catalog can change order.
    auto data = scene();
    data["sceneVersion"] = 2;
    next["sceneVersion"] = 2;
    next["layers"] = Json::parse(R"([{"id":"new","name":"New trail"},{"id":"park","name":"Park west"}])");
    World replacement(true, true);
    replacement.load(data);
    replacement.snapshot(next, choices);
    assert(replacement.takeAnnotationPaths().value().empty());
    replacement.step(home(), .014f);
    replacement.step(aim(replacement.placement.world({10, 37, 3}), LeftTouch, false), .014f);
    assert(replacement.hud["hint"] != "Path · Fence");
    replacement.step(open, .014f);
    button(replacement, 12);
    assert(replacement.hud["sub"].get<string>().find("Park west") != string::npos);
    assert(replacement.hud["cells"][1]["text"] == "Sketch path");
    button(replacement, 20);
    replacement.step(aim(replacement.placement.anchor, RightTouch, true), .014f);
    assert(replacement.outbox.size() == 1 && replacement.outbox[0]["layerId"] == "park");
    assert(replacement.layerChoices().hidden == choices.hidden);

    auto fresh = [&](Json changed) {
        World other(true, true);
        other.load(data);
        other.snapshot(std::move(changed), choices);
        return other.layerChoices();
    };
    auto removed = next;
    removed["layers"].erase(1);
    removed["pins"].erase(1);
    assert(fresh(removed).target.empty() && fresh(removed).hidden == choices.hidden);
    auto switched = next;
    switched["projectId"] = "elsewhere";
    assert(fresh(switched).target.empty() && fresh(switched).hidden.empty());
    next["projectSession"] = 5; // Same property after revocation or a different account.
    assert(fresh(next).target.empty() && fresh(next).hidden.empty());
}

static void layeredEditing() {
    World w(false, true);
    start(w, scene());
    auto next = layeredRoom();
    next["role"] = "owner";
    next["pins"][1]["canDelete"] = true;
    w.snapshot(next);
    const auto bench = w.placement.world({16, 37, 14});
    w.step(aim(bench, RightHand, true), .014f);
    w.step(aim(bench, RightHand, false), .014f);
    assert(w.hud["cells"][4]["text"] == "Edit here");
    button(w, 24);
    assert(w.hud["page"] == editHerePage && !w.hud["cells"][5]["enabled"]);
    button(w, 27);
    assert(w.hud["page"] == shapesPage);
    button(w, 27);
    button(w, 23);
    assert(w.hud["page"] == 0 && w.hud["sub"].get<string>().find("East park") != string::npos);
    button(w, 25);
    assert(w.hud["cells"][5]["text"] == "Confirm delete");
    next["pins"][1]["version"] = 4;
    w.snapshot(next);
    button(w, 25);
    assert(w.outbox.empty()); // A previously confirmed version cannot authorize a new one.
    button(w, 25);
    assert(w.outbox.back()["version"] == 4 && w.outbox.back()["id"] == "two");
    w.outbox.clear();
    button(w, 30);
    const auto here = w.placement.world({5, 37, 5});
    w.step(aim(here, LeftTouch, true), .014f);
    button(w, 24);
    button(w, 23);
    button(w, 20);
    assert(w.outbox.size() == 1 && w.outbox[0]["op"] == "pin" && w.outbox[0]["layerId"] == "park");
    assert(w.outbox[0]["note"] == "Check after rain");
    assert((fromWire(w.outbox[0]["points"][0]) - V{5, 37, 5}).length() < .001f);
    w.step(aim(here, LeftTouch, true), .014f);
    button(w, 24);
    button(w, 21); // Start at the inspected point.
    w.step(aim(bench, RightTouch, true), .014f);
    auto save = home();
    save.finish = true;
    w.step(save, .014f);
    assert(w.outbox.size() == 2 && w.outbox.back()["op"] == "line");
    assert(w.outbox.back()["layerId"] == "park" && !w.outbox.back().contains("note"));
    assert(w.outbox.back()["points"].size() == 2);
    // Removing the target while drawing must not post to General instead.
    w.step(aim(here, RightTouch, true), .014f);
    button(w, 24);
    button(w, 21);
    w.step(aim(bench, LeftTouch, true), .014f);
    next["pins"].erase(1);
    next["layers"].clear();
    w.snapshot(next);
    w.step(save, .014f);
    assert(w.outbox.size() == 2);
}

static void shapePreview(Sketch shape) {
    World w(true, true);
    auto data = scene();
    data["boundary"] = {{1, 1}, {19, 1}, {19, 19}, {1, 19}};
    data["elevations"] = {10, 12, 8, 12};
    start(w, data);
    auto next = layeredRoom();
    next["role"] = "editor";
    w.snapshot(next);
    // The center falls exactly on the diagonal joining two sloped faces.
    auto origin = w.placement.world(*w.terrain.ground(10, 10));
    auto edge = w.placement.world(*w.terrain.ground(13, 14));
    w.step(aim(origin, RightTouch, true), .014f);
    button(w, 24);
    button(w, 27);
    assert(w.hud["page"] == shapesPage);
    button(w, shape == Sketch::Circle ? 22 : 23);
    w.step(aim(edge, LeftTouch, false), .014f);
    assert(strokes(w, white, 4) >= 4);
    w.step(aim(edge, LeftTouch, true), .014f);
    assert(w.outbox.empty() && strokes(w, gold, 4) >= 4);
    auto undo = home();
    undo.back = true;
    w.step(undo, .014f);
    auto save = home();
    save.finish = true;
    w.step(save, .014f);
    assert(w.outbox.empty() && strokes(w, gold, 4) == 0);
    auto outside = w.placement.world(*w.terrain.ground(19.5f, 14));
    w.step(aim(outside, RightTouch, true), .014f);
    w.step(save, .014f);
    assert(w.outbox.empty());
    w.step(aim(edge, RightTouch, true), .014f);
    w.step(save, .014f);
    assert(w.outbox.size() == 1 && w.outbox[0]["op"] == "line");
    auto points = w.outbox[0]["points"];
    assert(points.size() == (shape == Sketch::Circle ? 65 : 5) && points.front() == points.back());
    for (const auto& xy : points) {
        auto v = fromWire(xy);
        assert(std::abs(v.y - w.terrain.ground(v.x, v.z)->y) < 1e-5f);
        if (shape == Sketch::Circle)
            assert(std::abs((v - V{10, 0, 10}).planar() - 5) < .001f);
    }
}

static void shapeCoverage() {
    MarkGeometry mask;
    mask.boundary = {{1, 0, 1},  {9, 0, 1},  {9, 0, 8},   {11, 0, 8},
                     {11, 0, 1}, {19, 0, 1}, {19, 0, 19}, {1, 0, 19}};
    std::vector<V> points;
    Terrain flat;
    flat.build({10, 10, 10, 10}, 2, 2, 20, 20);
    InspectionCoverage coverage;
    coverage.build(flat, 2, 2);
    assert(!mask.outline(Sketch::Rectangle, {3, 0, 3}, {17, 0, 10}, flat, coverage, points));
    assert(mask.outline(Sketch::Rectangle, {3, 0, 10}, {17, 0, 13}, flat, coverage, points));
    assert(!mask.outline(Sketch::Rectangle, {3, 0, 10}, {3, 0, 13}, flat, coverage, points));
    mask.boundary.clear();
    assert(!mask.outline(Sketch::Circle, {2, 0, 5}, {6, 0, 5}, flat, coverage, points));
    flat.build({10, 10, NAN, 10, 10, 10, 10, NAN, 10, 10}, 5, 2, 20, 20);
    coverage.build(flat, 5, 2);
    assert(!mask.outline(Sketch::Rectangle, {2, 0, 3}, {18, 0, 10}, flat, coverage, points));
}

static void gradeAndLegend() {
    World w(true, true);
    auto data = scene();
    data["proposedGrade"] = true;
    data["terrainNote"] = "Renamed test source";
    data["fieldEligible"] = false;
    data["elevations"] = {41, 41, 41, 41};
    data["layers"].clear();
    start(w, data);
    auto state = layeredRoom();
    state["pins"][1]["color"] = "#44cc11";
    state["pins"][0]["color"] = "#1177cc";
    w.snapshot(state);
    const auto bench = w.placement.world({16, 41, 14});
    w.step(aim(bench, RightTouch, true), .014f);
    assert(w.hud["headline"] == "Pin · Bench");
    assert(w.hud["story"] == "Check shade");
    button(w, 27);
    assert(w.hud["story"].get<string>().starts_with("Proposed elevation 41 ft"));
    button(w, 10);
    assert(!w.hud["cells"][3]["enabled"]);
    button(w, 11);
    button(w, 14);
    assert(w.hud["legend"].size() == 3);
    button(w, ToggleLegend);
    assert(w.legendHud["legend"].size() == 3);
    auto open = home();
    open.menu = true;
    w.step(open, .014f);
    button(w, 11);
    button(w, 26);
    button(w, 22); // Hide the named layer.
    button(w, 30);
    assert(w.legendHud["legend"].size() == 2);
    w.step(open, .014f);
    button(w, 11);
    button(w, 14);
    assert(w.hud["legend"].size() == 2);
}

static void proposalCompatibility() {
    for (bool legacy : {true, false}) {
        World w(true, true);
        auto data = scene();
        data["terrainNote"] = "Proposed grade · base Synthetic test grid";
        data["fieldEligible"] = true;
        data["flags"] = {{"a", {0, 0, 37}}, {"b", {10, 0, 37}}};
        if (!legacy)
            data["proposedGrade"] = false;
        start(w, data);
        w.step(aim(w.placement.world({16, 37, 14}), RightTouch, true), .014f);
        auto story = w.hud["story"].get<string>();
        assert(story.starts_with(legacy ? "Proposed elevation 37 ft" : "Ground elevation 37 ft"));
        button(w, 10);
        assert(w.hud["cells"][3]["enabled"] == !legacy);
    }
}

static void missingAndDense() {
    World w(true, true);
    auto data = scene();
    data["cols"] = 6;
    data["elevations"] = {37, 37, nullptr, 37, 37, 37, 37, 37, nullptr, 37, 37, 37};
    start(w, data);
    auto next = room();
    next["pins"][0]["points"] = {{1, 3, 37}, {19, 3, 37}};
    w.snapshot(next);
    auto lines = w.takeAnnotationPaths().value();
    assert(!lines.empty());
    for (const auto& line : lines)
        assert(line.end.x <= 4 || line.start.x >= 12);
    auto gap = w.placement.world({8, 37, 8});
    w.step(aim(gap, LeftTouch, true), .014f);
    assert(w.hud.contains("hint") && strokes(w, gold, 5) == 0);
    auto edge = w.placement.world({14, 37, 8});
    w.step(aim(edge, LeftTouch, false), .014f);
    assert(strokes(w, gold, 5) == 0); // Highlight cannot bridge the missing cells.

    InspectionCoverage coverage;
    InspectionIndex index;
    for (int i = 0; i < 30000; ++i)
        index.add({MapFeature::Path, 0, 0}, V{float(i), 0, 0}, V{float(i + 1), 0, 0});
    int visited = 0, highlighted = 0;
    MapHit best({25000.5f, 0, 0}, 1);
    index.nearest(best, coverage, [&](MapFeature) {
        ++visited;
        return true;
    });
    index.trace(best, coverage, [&](V, V) { ++highlighted; });
    assert(best.part == 25000 && visited <= 32 && highlighted > 0 && highlighted <= 193);
    assert(index.measure(best)->length == 30000);
}

int main() {
    pathsAndMarkers();
    switchSelections(true);
    switchSelections(false);
    panelShieldsTerrain();
    overlappingMarks();
    snappedLocation();
    roomChanges();
    savedPaths();
    denseSavedPaths();
    layerInspection();
    layeredEditing();
    richDetails();
    interruptedPhoto();
    lostPhotoBeforeLoading();
    temporaryLayerMatch();
    revisionChoices();
    shapeCoverage();
    shapePreview(Sketch::Circle);
    shapePreview(Sketch::Rectangle);
    gradeAndLegend();
    proposalCompatibility();
    missingAndDense();
}

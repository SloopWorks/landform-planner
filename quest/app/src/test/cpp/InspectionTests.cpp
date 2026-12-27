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

static void missingAndDense() {
    World w(true, true);
    auto data = scene();
    data["cols"] = 6;
    data["elevations"] = {37, 37, nullptr, 37, 37, 37, 37, 37, nullptr, 37, 37, 37};
    start(w, data);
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
    snappedLocation();
    roomChanges();
    missingAndDense();
}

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
static void button(World& w, int key) {
    auto q = w.display();
    auto box = control(key);
    V p = q.center + q.right * ((box.x + box.w * .5f) / panelPixels.w - .5f) +
          q.top * (.5f - (box.y + box.h * .5f) / panelPixels.h);
    w.step(aim(p, RightTouch, true), .014f);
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
    snappedLocation();
    roomChanges();
    missingAndDense();
}

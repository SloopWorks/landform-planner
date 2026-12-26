#include "World.hpp"
#include <cassert>
#include <fstream>
#include <iostream>
using namespace land;

static void geometry() {
    V a{5, 12, 3}, b{25, 15, 3};
    Placement model{a, {.1f, .4f, -1.f}, .004f, pi / 3, 4};
    auto local = model.local(model.world(b));
    assert((local - b).length() < .0001f);
    assert((fromWire(onWire(b)) - b).length() == 0);
    auto matrix = model.transform();
    auto& m = matrix.m;
    V world{m[0] * b.x + m[4] * b.y + m[8] * b.z + m[12], m[1] * b.x + m[5] * b.y + m[9] * b.z + m[13],
            m[2] * b.x + m[6] * b.y + m[10] * b.z + m[14]};
    assert((world - model.world(b)).length() < .0001f);
    assert(!align(a, b, {0, 0, 0}, {0, 1, 4}));
    assert(align(a, b, {0, 0, 0}, {0, 0, 20 * metres}));
    assert(!align(a, a, {0, 0, 0}, {0, 0, 0}));
    V mark{0, 3 * metres, -20 * metres};
    auto result = align(a, b, {0, 0, 0}, mark);
    assert(result && (result->world(b) - mark).length() < .0001f);
    Ray ray{{.2f, 1, 0}, {0, -1, 0}};
    assert(ray.plane(0)->y == 0);
    assert(!ray.plane(2));
    Terrain surface;
    surface.build({7, 7, 7, 7, NAN, 7}, 3, 2, 20, 10);
    assert(surface.indices.empty());
    surface.build({7, 7, 7, 7, 7, NAN}, 3, 2, 20, 10);
    assert(surface.indices.size() == 6);
    auto hit = surface.intersect({{4, 20, 5}, {0, -1, 0}});
    assert(hit && hit->y == 7.f);
    assert(!surface.intersect({{14, 20, 5}, {0, -1, 0}}));
    assert(buttonAt({.1f, .43f}) == 20);
    assert(buttonAt({.8f, .43f}) == 21);
}

static Json sample() {
    return Json::parse(R"({
        "sceneVersion":1,"fieldEligible":true,"title":"Fixture","width":20,"height":20,"cols":2,"rows":2,
        "elevations":[101,101,101,101],"layers":[{"title":"Edges","visible":true,"paths":[{"points":[[0,0,101],[0,10,101]]}],"pins":[]}],
        "flags":{"a":[0,0,101],"b":[10,0,101]}
    })");
}
static Json session() {
    return Json::parse(R"({
        "version":1,"sceneVersion":1,"role":"editor","projectId":"garden",
        "pins":[{"points":[[2,3,101]],"id":"mine","canDelete":true},{"points":[[7,3,101]],"id":"theirs","canDelete":false}],
        "people":[{"name":"Test guest","point":[4,8,101],"color":"#559977"}]
    })");
}
static Inputs home() {
    Inputs i;
    i.head = {0, 1.6f, 0};
    i.forward = {0, 0, -1};
    return i;
}
static void menu(World& w) {
    auto i = home();
    i.menu = true;
    w.step(i, .01f);
}
static void aim(World& w, V target) {
    auto i = home();
    i.pointers[RightTouch] = {Ray{i.head, (target - i.head).unit()}, true};
    w.step(i, .01f);
}
static void button(World& w, int key) {
    auto box = control(key);
    int x = box.x + box.w / 2, y = box.y + box.h / 2;
    assert(buttonAt({float(x) / 1152, float(y) / 704}) == key);
    auto q = w.menuQuad;
    V p = q.center + q.right * (float(x) / 1152 - .5f) + q.top * (.5f - float(y) / 704);
    aim(w, p);
}
static void transitions() {
    World w(true, true);
    w.step(home(), .01f);
    assert(!w.showTerrain());
    w.load(sample());
    w.snapshot(session());
    w.step(home(), .01f);
    assert(w.showTerrain());
    assert(w.labels().size() == 1);
    menu(w);
    button(w, 11);
    button(w, 27);
    button(w, 20);
    assert(!w.layers[0].visible);
    button(w, 12);
    button(w, 25);
    assert(w.outbox.empty());
    button(w, 25);
    assert(w.outbox.size() == 1 && w.outbox.back()["id"] == "mine");
    button(w, 20);
    aim(w, w.placement.anchor);
    assert(w.outbox.size() == 2);
    auto cmd = w.outbox.back();
    assert(cmd["op"] == "pin" && cmd["sceneVersion"] == 1 && cmd["projectId"] == "garden");
    assert((fromWire(cmd["points"][0]) - V{10, 101, 10}).length() < .001f);
    menu(w);
    button(w, 21);
    aim(w, w.placement.anchor);
    aim(w, w.placement.anchor + V{.1f, 0, 0});
    auto save = home();
    save.finish = true;
    w.step(save, .01f);
    assert(w.outbox.back()["op"] == "line" && w.outbox.back()["points"].size() == 2);
    auto viewer = session();
    viewer["version"] = 2;
    viewer["role"] = "viewer";
    w.snapshot(viewer);
    menu(w);
    button(w, 12);
    assert(!w.hud["cells"][0]["enabled"]);
    button(w, 20);
    button(w, 25);
    assert(w.outbox.size() == 3);
    button(w, 10);
    button(w, 23);
    assert(w.showTerrain() && w.hud["hint"].get<string>().find("Suggested") != string::npos);
    aim(w, w.placement.world({5, 101, 4}));
    assert(w.passthrough() && !w.showTerrain() && !w.showVectors());
    aim(w, {0, 0, -2});
    aim(w, {10 * metres, 0, -2});
    assert(w.showVectors() && !w.showTerrain() && w.passthrough());
    w.reset();
    w.step(home(), .01f);
    assert(w.showTerrain());
    menu(w);
    button(w, 10);
    button(w, 22);
    aim(w, w.placement.anchor);
    assert(w.showTerrain() && !w.passthrough() && w.placement.scale == metres);
    viewer["sceneVersion"] = 2;
    viewer["status"] = "Access changed";
    w.snapshot(viewer);
    w.step(home(), .01f);
    assert(!w.showTerrain() && !w.showVectors() && w.labels().empty());
    for (bool omitted : {true, false}) {
        auto coarse = sample();
        coarse["fieldEligible"] = false;
        coarse["terrainNote"] = "Regional surface";
        if (omitted)
            coarse.erase("fieldEligible");
        World overview(true, true);
        overview.load(coarse);
        overview.snapshot(session());
        overview.step(home(), .01f);
        menu(overview);
        button(overview, 10);
        assert(overview.hud["mode"] == "OVERVIEW ONLY");
        assert(!overview.hud["cells"][3]["enabled"] && overview.hud["sub"] == "Regional surface");
        button(overview, 23);
        assert(overview.showTerrain());
        button(overview, 12);
        assert(!overview.hud["cells"][3]["enabled"]);
    }
    World fallback(true, true);
    fallback.load(sample());
    fallback.snapshot(session());
    fallback.step(home(), .01f);
    fallback.disableCamera();
    fallback.step(home(), .01f);
    assert(fallback.showTerrain() && !fallback.passthrough());
    World vr(false, false);
    vr.load(sample());
    vr.snapshot(session());
    vr.step(home(), .01f);
    assert(!vr.passthrough());
    menu(vr);
    button(vr, 10);
    assert(!vr.hud["cells"][3]["enabled"]);
}

static void dock(World& w, int key) {
    auto q = w.display();
    auto box = dockControl(key);
    auto in = home();
    V hand = in.head + V{-.18f, -.30f, -.51f};
    V target = q.center + q.right * ((box.x + box.w / 2.f) / 1408 - .5f);
    in.pointers[LeftHand] = {Ray{hand, (target - hand).unit()}, true};
    w.step(in, .01f);
}
static V onPanel(const Quad& q, int key) {
    auto box = control(key);
    return q.center + q.right * ((box.x + box.w * .5f) / 1152 - .5f) +
           q.top * (.5f - (box.y + box.h * .5f) / 704);
}
static void reach() {
    World w(true, true);
    w.load(sample());
    w.snapshot(session());
    w.step(home(), .01f);
    auto strip = w.display();
    auto seated = home();
    seated.head.y = 1.12f;
    w.step(seated, .014f);
    auto low = w.display();
    assert(low.center.y > .15f && (low.center - seated.head).planar() > 1.3f);
    assert(std::abs(low.right.length() / (low.center - seated.head).length() -
                    strip.right.length() / (strip.center - home().head).length()) < .001f);
    w.step(home(), .014f);
    auto glance = home();
    glance.forward = glance.forward.spin(-.32f);
    w.step(glance, .01f);
    // Looking toward Menu must not slide the strip away from the pointing hand.
    assert((strip.center - w.display().center).length() < .001f);
    menu(w);
    auto panel = w.display();
    assert((panel.center - home().head).planar() >= 1.7f);
    for (float side : {-1.f, 1.f}) {
        for (float reach : {.28f, .68f, .86f}) {
            auto hand = home().head + V{side * .24f, -.34f, -reach};
            for (int key : {10, 11, 15, 20, 25, 26, 27, 28, 29, 30}) {
                auto hit = panel.target({hand, (onPanel(panel, key) - hand).unit()});
                assert(hit && buttonAt(*hit) == key);
            }
        }
    }
    auto lean = home();
    lean.head.z -= .66f;
    w.step(lean, .01f);
    assert((w.display().center - lean.head).planar() > 1.38f);
}
static void handInput() {
    World w(true, true);
    w.load(sample());
    w.snapshot(session());
    w.step(home(), .014f);
    menu(w);
    auto q = w.display();
    auto in = home();
    // A hand on Layers beats an idle controller and a resting hand.
    V hand = in.head + V{-.22f, -.33f, -.57f};
    auto toward = [&](V p) { return Ray{hand, (p - hand).unit()}; };
    auto miss = toward(q.center + q.right);
    in.pointers[RightHand] = {miss};
    in.pointers[LeftHand] = {toward(onPanel(q, 11))};
    in.pointers[RightTouch] = {toward(onPanel(q, 10))};
    w.step(in, .014f);
    assert(w.hud["hover"] == 11 && w.hud["hands"] == true);
    assert((w.dynamic.front().end - onPanel(q, 11)).length() < .0001f);
    // An unavailable record must not steal aim from the other hand.
    in.pointers[LeftHand] = {toward(onPanel(q, 24))};
    in.pointers[RightHand] = {toward(onPanel(q, 11))};
    w.step(in, .014f);
    assert(w.hud["hover"] == 11);
    in.pointers[LeftHand] = {toward(onPanel(q, 11))};
    in.pointers[RightHand] = {miss};
    w.step(in, .014f);
    // Close the pinch in the small gap below the highlighted tab.
    auto edge = onPanel(q, 11) - q.top * (44.f / 704);
    in.pointers[LeftHand] = {toward(edge), true};
    w.step(in, .014f);
    assert(w.hud["tab"] == Layers && w.handControlPressed);
    in.pointers[LeftHand] = {toward(onPanel(q, 10))};
    in.pointers[RightHand] = {toward(onPanel(q, 14)), true};
    w.step(in, .014f);
    assert(w.hud["tab"] == Details && w.handControlPressed);
    in.pointers[RightHand].click = false;
    // Explicit action wins on each controller, even with both hands present.
    for (auto side : {LeftTouch, RightTouch}) {
        in.pointers[side] = {toward(onPanel(q, side == LeftTouch ? 11 : 15)), true};
        w.step(in, .014f);
        assert(w.hud["tab"] == (side == LeftTouch ? Layers : Ask) && !w.handControlPressed);
        in.pointers[side].click = false;
    }
    // Misses end on the extended panel plane. Neither a miss nor a controller
    // over a different target can convert a missed pinch into a click.
    in.pointers[LeftHand] = {miss, true};
    w.step(in, .014f);
    assert(w.hud["tab"] == Ask && w.hud["hover"] == -1 && !w.handControlPressed);
    assert(std::abs(w.dynamic.front().end.z - q.center.z) < .0001f);
    button(w, 12);
    button(w, 20);
    auto strip = w.display();
    in = home();
    in.pointers[RightHand] = {toward(strip.center), true};
    w.step(in, .014f);
    assert(w.outbox.empty()); // The instruction strip shields the map under it.
}
static void headControl() {
    World w(true, true);
    w.load(sample());
    w.snapshot(session());
    w.step(home(), .014f);
    HandGestures gestures;
    // A tracked but badly aimed hand can still open and operate the panel.
    auto sampleHand = [&](Pinches pinch, V forward = {0, 0, -1}) {
        auto in = home();
        in.forward = forward;
        in.pointers[RightHand].ray = Ray{{.3f, 1, -.55f}, {0, -1, 0}};
        gestures.sample(in, RightHand, pinch, .02f);
        w.step(in, .02f);
    };
    sampleHand({});
    sampleHand({.middle = true});
    sampleHand({});
    assert(w.hud["tab"] == View && !w.hud["headAim"]);
    for (int i = 0; i < 35; ++i)
        sampleHand({.middle = true});
    sampleHand({});
    assert(w.hud["headAim"] == true);
    auto lookAt = [&](int key) { return (onPanel(w.display(), key) - home().head).unit(); };
    sampleHand({}, lookAt(11));
    assert(w.hud["hover"] == 11);
    sampleHand({.index = true}, lookAt(11));
    assert(w.hud["tab"] == Layers && w.handControlPressed);
    sampleHand({.index = true}, lookAt(15));
    assert(w.hud["tab"] == Layers && !w.handControlPressed);
    gestures.cancel();
    sampleHand({.index = true}, lookAt(15));
    assert(w.hud["tab"] == Layers && !w.handControlPressed);
    sampleHand({});
    sampleHand({.index = true}, lookAt(30));
    assert(w.hud.contains("hint"));
    sampleHand({});
    for (int i = 0; i < 35; ++i)
        sampleHand({.middle = true});
    sampleHand({});
    assert(w.hud["headAim"] == true && w.hud["tab"] == Layers);
    sampleHand({.middle = true});
    gestures.cancel();
    sampleHand({});
    assert(w.hud["headAim"] == true);
    sampleHand({.ring = true});
    assert(w.hud.contains("hint"));
    menu(w);
    assert(w.hud["headAim"] == false);
}
static void twoHands() {
    World w(true, true);
    w.load(sample());
    w.snapshot(session());
    w.step(home(), .014f);
    auto start = w.placement;
    HandGestures hands[2];
    auto frame = [&](float span, bool left, bool right, bool loseLeft = false) {
        auto in = home();
        for (int i : {0, 1}) {
            auto side = i ? RightHand : LeftHand;
            if (!i && loseLeft) {
                hands[i].cancel();
                continue;
            }
            V tip = in.head + V{(i ? 1 : -1) * span / 2, -.30f, -.45f};
            in.pointers[side].ray = Ray{tip, (start.anchor - tip).unit()};
            hands[i].sample(in, side, {.index = i ? right : left}, .014f, tip);
        }
        w.step(in, .014f);
    };
    frame(.3f, false, false);
    // Distinct hand origins cast two visible rays before either pinch.
    int rays = 0;
    for (auto& line : w.dynamic)
        if ((line.end - line.start).length() > .5f && std::abs(line.start.z + .45f) < .001f)
            rays++;
    assert(rays == 2);
    frame(.3f, true, false);
    assert(!w.zooming() && w.placement.scale == start.scale);
    frame(.3f, true, true);
    assert(w.zooming() && w.placement.scale == start.scale);
    for (int i = 0; i < 30; ++i)
        frame(.6f, true, true);
    assert(std::abs(w.placement.scale / start.scale - 2) < .001f);
    assert(w.hud["hint"].get<string>().find("200%") != string::npos);
    assert((w.placement.anchor - start.anchor).length() < .0001f);
    for (int i = 0; i < 30; ++i)
        frame(.15f, true, true);
    assert(std::abs(w.placement.scale / start.scale - .5f) < .001f);
    float last = w.placement.scale;
    frame(.5f, true, false);
    frame(.5f, true, true);
    assert(w.placement.scale == last && !w.zooming());
    frame(.2f, false, false);
    frame(.2f, true, true);
    frame(.3f, true, true);
    assert(w.placement.scale > last);
    last = w.placement.scale;
    frame(.4f, true, true, true);
    frame(.5f, true, true);
    assert(!w.zooming() && w.placement.scale == last && w.outbox.empty());
    frame(.3f, false, false);
    menu(w);
    assert(w.hud["tab"] == View); // No stray inspection from either first pinch.
    frame(.3f, true, true);
    frame(.6f, true, true);
    assert(w.placement.scale == last && !w.zooming());
    frame(.3f, false, false);
    menu(w);
    frame(.3f, true, false);
    frame(.3f, false, false);
    menu(w);
    assert(w.hud["tab"] == Details);
}
static void navigation() {
    World w(true, true);
    auto scene = sample();
    scene["layers"][0]["id"] = "soil";
    scene["layers"][0]["note"] = "Soil survey.\nA · Representative · 0–10 cm · Silt";
    w.load(scene);
    w.snapshot(session());
    w.guideRequested = true;
    w.step(home(), .01f);
    assert(w.hud["tab"] == Guide && w.hud["page"] == 0);
    for (size_t i = 0; i < std::size(guideCards); ++i) {
        assert(w.hud["page"] == i && !w.hud["story"].get<string>().empty());
        button(w, 25);
    }
    assert(w.guideDismissed && w.hud.contains("hint"));
    dock(w, 0);
    button(w, 28);
    assert(w.hud["tab"] == Guide && w.hud["page"] == 0);
    button(w, 24);
    assert(w.hud["tab"] == View);
    button(w, 27);
    button(w, 21); // zoom
    button(w, 23); // turn
    button(w, 27);
    button(w, 20); // pan
    auto prior = w.placement.transform().m;
    button(w, 27);
    button(w, 21); // black
    assert(w.backdrop == 1 && !w.passthrough() && w.placement.transform().m == prior);
    button(w, 25); // passthrough
    assert(w.passthrough() && w.placement.transform().m == prior);
    button(w, 30);
    dock(w, 2);
    assert(!w.passthrough() && w.placement.transform().m == prior);
    dock(w, 0);
    button(w, 10);
    button(w, 22);
    aim(w, w.placement.anchor);
    assert(w.placement.scale == metres);
    auto back = home();
    back.back = true;
    w.step(back, .01f);
    assert(w.placement.transform().m == prior && !w.passthrough());
    dock(w, 0);
    auto turn = home();
    turn.forward = {0, 0, 1};
    w.step(turn, .01f);
    assert(w.menuQuad.center.z > 0);
    w.step(home(), .01f);
    button(w, 11);
    button(w, 24);
    assert(!w.layers[0].visible);
    button(w, 25);
    assert(w.layers[0].visible);
    button(w, 24);
    button(w, 15);
    assert(!w.hud["cells"][0]["enabled"]);
    button(w, 23);
    assert(w.hud["note"].get<string>().find("unknown") != string::npos);
    w.receiveVoice("ready");
    w.step(home(), .01f);
    button(w, 20);
    assert(w.startVoice);
    w.receiveVoice("soil");
    w.step(home(), .01f);
    assert(w.layers[0].visible && w.hud["tab"] == Details);
    assert(w.hud["story"].get<string>().find("Silt") != string::npos);
    button(w, 15);
    button(w, 20);
    button(w, 30);
    w.receiveVoice("home"); // ignore a late result after closing Ask
    w.step(home(), .01f);
    assert(w.placement.transform().m == prior);
    dock(w, 1);
    assert(w.placement.transform().m != prior);
    aim(w, w.placement.anchor);
    dock(w, 0);
    assert(w.hud["tab"] == Details && w.hud["story"].get<string>().find("101 ft") != string::npos);
    button(w, 12);
    button(w, 21);
    aim(w, w.placement.anchor);
    dock(w, 2);
    aim(w, w.placement.anchor + V{.08f, 0, 0});
    dock(w, 0);
    button(w, 21);
    assert(w.outbox.size() == 1 && w.outbox[0]["points"].size() == 2);
}

static void demo(const char* file) {
    std::ifstream input(file);
    assert(input);
    Json j = Json::parse(input);
    j["sceneVersion"] = 1;
    j["title"] = j["name"];
    auto flags = j.at("flags");
    j["flags"] = {{"a", flags[0]}, {"b", flags[1]}};
    for (auto& layer : j["layers"])
        layer["visible"] = true;
    World w(true, true);
    w.load(j);
    w.snapshot(session());
    w.step(home(), .01f);
    assert(w.showTerrain() && !w.terrain.indices.empty() && w.layers.size() >= 3);
    assert(w.terrain.vertices.size() == j.at("elevations").size());
    auto hit = w.terrain.intersect({w.terrain.center + up * 3000, up * (-1)});
    assert(hit);
    std::cout << "Demo: " << w.terrain.vertices.size() << " vertices, " << w.terrain.indices.size() / 3
              << " triangles, " << w.layers.size() << " overlays\n";
}
int main(int argc, char** argv) {
    assert(argc == 2);
    geometry();
    transitions();
    reach();
    handInput();
    headControl();
    twoHands();
    navigation();
    demo(argv[1]);
    std::cout << "Spatial checks passed\n";
}

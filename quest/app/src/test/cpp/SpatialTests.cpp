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
    i.click = true;
    i.ray = Ray{i.head, (target - i.head).unit()};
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
    in.hands = true;
    in.click = true;
    V target = q.center + q.right * ((box.x + box.w / 2.f) / 1408 - .5f);
    in.ray = Ray{in.head, (target - in.head).unit()};
    w.step(in, .01f);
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
    navigation();
    demo(argv[1]);
    std::cout << "Spatial checks passed\n";
}

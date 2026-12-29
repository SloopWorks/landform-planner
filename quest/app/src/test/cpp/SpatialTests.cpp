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
    assert(buttonAt({.1f, .36f}) == 20);
    assert(buttonAt({.8f, .36f}) == 21);
}

static void terrainPatches() {
    // Non-square spacing, edge strips, a hole on a patch boundary and a final partial patch.
    constexpr int cols = 39, rows = 27;
    std::vector<float> heights;
    for (int r = 0; r < rows; ++r)
        for (int c = 0; c < cols; ++c)
            heights.push_back(float(40 + c - r));
    heights[12 * cols + 12] = NAN;
    Terrain mesh;
    mesh.build(heights, cols, rows, 76, 104);
    assert(mesh.patches.size() == 12 && mesh.indices.size() == 6 * ((cols - 1) * (rows - 1) - 4));
    V expected = V{-.5f, 1, .25f}.unit();
    for (auto i : mesh.indices)
        assert((mesh.vertices[i].normal - expected).length() < .00001f);
    assert(!mesh.intersect({{24, 200, 48}, {0, -1, 0}}));
    assert(mesh.intersect({{48, 200, 48}, {0, -1, 0}}));
    assert(mesh.intersect({{76, 200, 104}, {0, -1, 0}}));
    auto brute = mesh;
    brute.patches = {{0, mesh.indices.size(), {-1000, -1000, -1000}, {1000, 1000, 1000}}};
    for (int i = 0; i < 300; i++) {
        V origin = {float(i % 91), 90, float(i % 113)};
        V target = {float(i * 13 % 79), 40, float(i * 23 % 109)};
        Ray oblique{origin, (target - origin).unit()};
        auto hit = mesh.intersect(oblique), reference = brute.intersect(oblique);
        assert(hit.has_value() == reference.has_value());
        if (hit)
            assert((*hit - *reference).length() < .0001f);
    }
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
    assert(buttonAt({float(x) / panelPixels.w, float(y) / panelPixels.h}) == key);
    auto q = w.display();
    V p = q.center + q.right * (float(x) / panelPixels.w - .5f) + q.top * (.5f - float(y) / panelPixels.h);
    aim(w, p);
}
static void liveTable() {
    World w(true, true);
    w.load(sample());
    auto next = session();
    next["projectSession"] = 1;
    next["live"] = Json::parse(R"({"self":"watch","presenter":"lead","epoch":"one","name":"You · Web",
        "view":{"x":4,"y":7,"yaw":90,"zoom":2,"relief":1,"hidden":[""]}})");
    w.snapshot(next);
    w.step(home(), .01f);
    auto local = w.placement;
    menu(w);
    button(w, 13);
    assert(w.hud["cells"][0]["text"] == "Follow");
    button(w, 20);
    button(w, 21);
    for (int i = 0; i < 50; ++i) w.step(home(), .02f);
    assert((w.placement.anchor - local.anchor).length() < .0001f);
    assert((w.placement.origin - V{4,101,7}).length() < .001f);
    assert(std::abs(w.placement.yaw + pi / 2) < .001f);
    assert(std::abs(w.placement.scale / local.scale - 2) < .001f);
    assert(std::abs(w.placement.exaggeration - 1) < .001f);
    assert(w.layerChoices().hidden.empty()); // matching never persists
    assert(w.hud["cells"][0]["text"] == "Explore freely");
    menu(w);
    auto manual = home();
    manual.turn = 1.f;
    w.step(manual, .02f);
    auto yaw = w.placement.yaw;
    w.step(home(), .1f);
    assert(w.placement.yaw == yaw && yaw > -pi / 2);
    menu(w);
    button(w, 13);
    assert(w.hud["cells"][0]["text"] == "Follow");
    button(w, 20);
    next["live"]["epoch"] = "two";
    w.snapshot(next);
    w.step(home(), .02f);
    assert(w.hud["cells"][0]["text"] == "Follow");
    next["live"]["presenter"] = "watch";
    next["live"].erase("view");
    w.snapshot(next);
    w.step(home(), .1f);
    assert(w.outbox.back()["type"] == "motion");
    assert(w.outbox.back()["view"].size() == 6);
    assert(!w.outbox.back()["view"].contains("anchor"));
    auto n = w.outbox.size();
    w.step(home(), .2f);
    assert(w.outbox.size() == n);
    button(w, 20);
    assert(w.outbox.back()["type"] == "stop");
    next.erase("live");
    w.snapshot(next);
    w.step(home(), .1f);
    assert(!w.hud["cells"][0]["enabled"].get<bool>());
}
static void liveDrawings() {
    World w(true, true);
    auto next = session();
    next["projectSession"] = 1;
    next["live"] = Json::parse(R"({"self":"mine","presenter":"","epoch":"","name":""})");
    w.load(sample());
    w.snapshot(next);
    w.step(home(), .02f);
    auto point = [&](V target, bool click) {
        auto in = home();
        in.pointers[RightTouch] = {Ray{in.head, (w.placement.world(target) - in.head).unit()}, click};
        w.step(in, .06f);
    };
    point({6,101,7}, true);
    assert(w.hud["tab"] == Details);
    button(w, 13);
    auto anchor = w.placement.anchor;
    button(w, 22);
    assert(std::abs(w.placement.origin.x - 6) < .001f && std::abs(w.placement.origin.z - 7) < .001f);
    assert((w.placement.anchor - anchor).length() < .001f);
    assert(w.outbox.empty());
    menu(w);
    button(w, 13);
    button(w, 23); // Explicitly start pointing.
    point({9,101,9}, false);
    assert(w.outbox.size() == 1 && w.outbox.back()["op"] == "cursor");
    assert(w.outbox.back()["self"] == "mine");
    assert(w.outbox.back()["point"].size() == 3);
    w.step(home(), .06f);
    assert(w.outbox.back()["point"].is_null());
    auto back = home();
    back.back = true;
    w.step(back, .05f);
    w.outbox.clear();

    menu(w);
    button(w, 12);
    button(w, 21); // No preview without explicit opt-in.
    point({6,101,7}, true);
    point({8,101,9}, false);
    assert(w.outbox.empty());
    menu(w);
    button(w, 13);
    button(w, 24);
    menu(w);
    point({8,101,9}, false);
    assert(w.outbox.back()["sketch"].size() == 2);
    w.interrupt();
    assert(w.outbox.back()["sketch"].is_null());
    w.outbox.clear();
    point({9,101,9}, false);
    assert(w.outbox.empty()); // no automatic preview after lost tracking
    point({9,101,9}, true);
    auto save = home();
    save.finish = true;
    w.step(save, .06f);
    assert(w.outbox.size() == 1 && w.outbox.back()["op"] == "line");

    // The motion-only bridge must neither replace durable marks nor turn a preview into a pick target.
    w.snapshot(Json::parse(R"({"version":2,"sceneVersion":1,"live":{"self":"mine"},
        "people":[{"name":"You · Web","color":"#fab060","sketch":[[6,7,101],[8,7,101]]}]})"));
    w.step(home(), .02f);
    assert(w.labels()[0].text == "Preview · You · Web");
    w.snapshot(Json::parse(R"({"version":3,"sceneVersion":1,"live":{"self":"mine"},
        "people":[{"name":"You · Web","color":"#fab060","point":[8,7,101]},
                  {"name":"Sam · Web","color":"#1accfa","point":[8,7,101]},
                  {"name":"Jo · Quest","color":"#fa5caa","point":[8,7,101]}]})"));
    auto labels = w.step(home(), .02f);
    assert(labels.size() == 3);
    for (int i = 1; i < 3; ++i) {
        const auto& previous = labels[i - 1].surface;
        const auto& current = labels[i].surface;
        assert(current.center.y - previous.center.y >= previous.top.length());
        assert(labels[i].color != labels[i - 1].color);
    }
    point({8,101,7}, true);
    assert(w.hud["headline"] == "Terrain");
    button(w, 30);
    point({7,101,3}, true);
    assert(w.hud["headline"] != "Terrain");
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

static V onStrip(const Quad& q, int key) {
    auto box = dockControl(key);
    return q.center + q.right * ((box.x + box.w / 2.f) / stripPixels.w - .5f);
}
static void dock(World& w, int key) {
    auto q = w.display();
    auto in = home();
    V hand = in.head + V{-.18f, -.30f, -.51f};
    V target = onStrip(q, key);
    in.pointers[LeftHand] = {Ray{hand, (target - hand).unit()}, true};
    w.step(in, .01f);
}
static V onPanel(const Quad& q, int key) {
    auto box = control(key);
    return q.center + q.right * ((box.x + box.w * .5f) / panelPixels.w - .5f) +
           q.top * (.5f - (box.y + box.h * .5f) / panelPixels.h);
}
static void reach() {
    World w(true, true);
    w.load(sample());
    w.snapshot(session());
    w.step(home(), .01f);
    auto strip = w.display();
    assert(std::abs(strip.center.y - home().head.y) < .001f);
    assert((w.placement.anchor - V{0, .7f, -1.2f}).length() < .001f);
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
    assert(std::abs(panel.center.y - home().head.y) < .001f);
    assert((panel.center - home().head).planar() >= 1.7f);
    for (auto vertex : w.terrain.vertices) {
        Ray ray{home().head, (w.placement.world(vertex.point) - home().head).unit()};
        assert(!strip.target(ray) && !panel.target(ray));
    }
    for (float side : {-1.f, 1.f}) {
        for (float reach : {.28f, .68f, .86f}) {
            auto hand = home().head + V{side * .24f, -.34f, -reach};
            for (int key : {10, 11, 15, 20, 25, 26, 27, 28, 29, 30, int(MovePanel), int(SizePanel),
                            int(ResetLayout)}) {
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
static Inputs pointing(Source source, V target, bool pressed, bool held) {
    auto in = home();
    bool left = source == LeftTouch || source == LeftHand;
    V origin = in.head + V{left ? -.24f : .24f, -.32f, -.56f};
    auto& pointer = in.pointers[source];
    pointer.ray = Ray{origin, (target - origin).unit()};
    pointer.held = held;
    pointer.click = pressed;
    if (held && source >= LeftHand)
        pointer.grip = origin;
    return in;
}

static void drag(World& world, Source source, int key, V delta) {
    const auto saved = world.layout();
    const bool strip = world.hud.contains("hint");
    V start = strip ? onStrip(world.display(), key) : onPanel(world.display(), key);
    world.step(pointing(source, start, true, true), .014f);
    assert(world.hud[strip ? "dock" : "hover"] == key);
    auto held = pointing(source, start + delta, false, true);
    // No other source can steal the drag and no stick or spread can move the study.
    auto other = source == LeftHand ? RightHand : LeftHand;
    held.pointers[other] = pointing(other, world.placement.anchor, true, true).pointers[other];
    held.zoom = held.turn = 1;
    world.step(held, .014f);
    assert(!world.holdingTable() && world.layout() == saved);
    auto preview = world.display();
    world.step(pointing(source, start + delta, false, false), .014f);
    assert((world.display().center - preview.center).length() < .001f);
    assert((world.display().right - preview.right).length() < .001f);
    assert((world.display().top - preview.top).length() < .001f);
    assert(world.layout() != saved);
}

static void panelLayout() {
    auto seated = home();
    seated.head.y = 1.02f;
    for (bool stage : {true, false}) {
        World vr(false, stage);
        auto view = seated;
        if (!stage)
            view.head.y = 0; // LOCAL space has an arbitrary origin.
        view.forward = {0, -.8f, -.6f};
        vr.step(view, .014f);
        assert(std::abs(vr.placement.anchor.y - (stage ? .25f : -.90f)) < .001f);
        assert(std::abs(vr.display().center.y - view.head.y) < .001f);
    }
    World w(true, true);
    w.load(sample());
    w.snapshot(session());
    w.step(home(), .014f);
    const auto terrain = w.placement.transform().m;
    auto strip = w.display();
    V offset{.27f, -.12f, 0};
    drag(w, LeftHand, MovePanel, offset);
    drag(w, RightTouch, SizePanel, {.19f, .06f, 0});
    assert((w.display().center - strip.center - offset).length() < .001f);
    assert(w.display().right.length() > strip.right.length());
    assert(w.display().top.length() < strip.top.length());
    const PanelShape changedStrip = w.layout().strip;
    assert(w.layout().panel == PanelShape{});
    dock(w, 2); // Switching to VR keeps both layouts.
    assert(!w.passthrough() && w.layout().strip == changedStrip);
    dock(w, 0);
    auto panel = w.display();
    drag(w, LeftTouch, MovePanel, offset * -1.f);
    drag(w, RightHand, SizePanel, {-.12f, -.09f, 0});
    assert((w.display().center - panel.center + offset).length() < .001f);
    assert(w.display().right.length() < panel.right.length());
    assert(w.display().top.length() > panel.top.length());
    assert(w.layout().strip == changedStrip);
    assert(w.outbox.empty() && w.placement.transform().m == terrain);
    auto saved = w.layout();
    button(w, 28);
    assert(w.hud["tab"] == Guide && saved == w.layout());
    button(w, 14);
    assert(w.hud["tab"] == Details && saved == w.layout());
    button(w, 29); // Home fits the study without overwriting the layout.
    assert(w.hud.contains("hint") && w.layout() == saved);

    // Simulate an app restart with a different viewer position and heading.
    World restored(true, true);
    restored.restoreLayout(PanelLayout::restore(saved.values()));
    restored.load(sample());
    restored.snapshot(session());
    auto view = home();
    view.head = {2, 1.4f, 3};
    view.forward = {1, 0, 0};
    restored.step(view, .014f);
    assert(restored.layout() == saved);
    V center = view.head + view.forward * 1.85f;
    assert((restored.display().center - center - offset.spin(pi / 2)).length() < .001f);
    view.menu = true;
    restored.step(view, .014f);
    assert((restored.display().center - center + offset.spin(pi / 2)).length() < .001f);
    assert(std::abs(restored.display().right.length() - panel.right.length() * saved.panel.width) < .001f);
    assert(std::abs(restored.display().top.length() - panel.top.length() * saved.panel.height) < .001f);
    restored.step(home(), .014f); // Tracking recovers from a large translation.
    button(restored, ResetLayout);
    assert(restored.layout() == PanelLayout{} && restored.outbox.empty());
    assert((restored.display().center - panel.center).length() < .001f);
    button(restored, 30);
    assert((restored.display().center - strip.center).length() < .001f);
    auto broken = saved.values();
    broken[0] = INFINITY;
    broken[7] = 0;
    assert(PanelLayout::restore(broken) == PanelLayout{});
    broken = saved.values();
    broken[5] = NAN;
    assert(PanelLayout::restore(broken).panel == PanelShape{});
    assert(PanelLayout::restore(broken).strip == changedStrip);
}

static void panelCapture() {
    World w(true, true);
    w.load(sample());
    w.snapshot(session());
    w.step(home(), .014f);
    menu(w);
    button(w, 12);
    button(w, 21);
    aim(w, w.placement.anchor);
    auto start = w.display();
    auto grab = onStrip(start, MovePanel);
    for (int cancel = 0; cancel < 3; ++cancel) {
        w.step(pointing(LeftHand, grab, true, true), .014f);
        w.step(pointing(LeftHand, grab + up * .25f, false, true), .014f);
        assert(w.display().center.y > start.center.y);
        if (cancel == 0)
            w.interrupt();
        else {
            auto interrupt = home(); // No tracked ray, or an explicit cancel.
            interrupt.back = cancel == 2;
            w.step(interrupt, .014f);
        }
        assert((w.display().center - start.center).length() < .001f && w.layout() == PanelLayout{});
    }
    // A suspended controller action cannot commit, restart the drag, or
    // select a vertex on reconnection until the trigger is released.
    TouchTrigger trigger;
    auto sampleTrigger = [&](V target, bool active, float value) {
        auto input = pointing(RightTouch, target, false, false);
        auto& pointer = input.pointers[RightTouch];
        trigger.sample(pointer, active, value);
        w.step(input, .014f);
        return pointer;
    };
    assert(sampleTrigger(grab, true, .8f).click);
    assert(sampleTrigger(grab + up * .3f, true, .45f).held);
    assert(w.display().center.y > start.center.y);
    assert(!sampleTrigger(grab, false, 0).ray);
    assert(w.layout() == PanelLayout{} && w.display().center.y == start.center.y);
    assert(!sampleTrigger(w.placement.anchor, true, .8f).click);
    assert(!sampleTrigger(w.placement.anchor, true, .2f).held);
    // A held trigger must not create points as the strip crosses the table.
    drag(w, RightTouch, MovePanel, {.26f, -.40f, 0});
    aim(w, w.placement.anchor + V{.12f, 0, 0});
    dock(w, 0);
    button(w, 21);
    assert(w.outbox.size() == 1 && w.outbox.front()["points"].size() == 2);
    auto headAim = home();
    headAim.headAim = true;
    w.step(headAim, .01f);
    HandGestures gestures;
    auto look = [&](V target, bool pinched) {
        auto in = home();
        in.forward = (target - in.head).unit();
        in.pointers[RightHand].ray = Ray{{.2f, 1, -.4f}, {0, -1, 0}};
        gestures.sample(in, RightHand, {.index = pinched}, .014f);
        w.step(in, .014f);
    };
    auto point = onPanel(w.display(), MovePanel);
    look(point, false);
    look(point, true);
    look(point + V{1, -.8f, 0}, true);
    look(point + V{1, -.8f, 0}, false);
    assert(w.layout().panel.x == .70f && w.layout().panel.y == -.60f);
    point = onPanel(w.display(), SizePanel);
    look(point, true);
    look(point + V{.31f, -.28f, 0}, true);
    look(point + V{.31f, -.28f, 0}, false);
    assert(w.layout().panel.width == 1.25f && w.layout().panel.height == 1.25f);
    auto enlarged = w.display();
    look(onPanel(enlarged, SizePanel), false);
    assert(w.hud["hover"] == SizePanel && (w.display().center - enlarged.center).length() < .001f);
    look(onPanel(enlarged, ResetLayout), true);
    assert(w.layout() == PanelLayout{} && w.hud["headAim"] == true);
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
    assert((w.pointers.front().end - onPanel(q, 11)).length() < .0001f);
    // An unavailable record must not steal aim from the other hand.
    in.pointers[LeftHand] = {toward(onPanel(q, 24))};
    in.pointers[RightHand] = {toward(onPanel(q, 11))};
    w.step(in, .014f);
    assert(w.hud["hover"] == 11);
    in.pointers[LeftHand] = {toward(onPanel(q, 11))};
    in.pointers[RightHand] = {miss};
    w.step(in, .014f);
    // Close the pinch in the small gap below the highlighted tab.
    auto edge = onPanel(q, 11) - q.top * (44.f / panelPixels.h);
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
    assert(std::abs(w.pointers.front().end.z - q.center.z) < .0001f);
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
    // After closing head aim, looking at the table cannot turn a missed
    // hand pinch into a map inspection.
    for (bool pressed : {true, false}) {
        auto miss = pointing(RightHand, home().head + V{2, 0, 0}, pressed, pressed);
        miss.forward = (w.placement.anchor - miss.head).unit();
        w.step(miss, .014f);
        assert(w.hud.contains("hint") && w.outbox.empty());
    }
    menu(w);
    assert(w.hud["headAim"] == false);
}
static void turning() {
    TabletopGesture gesture;
    Inputs in = home();
    auto& left = in.pointers[LeftHand];
    auto& right = in.pointers[RightHand];
    left.ray = right.ray = Ray{in.head, in.forward};
    left.held = right.held = true;
    Placement table{{}, {0, .7f, -1.2f}, .05f, .7f};
    auto step = [&] { return gesture.update(in, true, .014f, 20.f, table); };
    auto pose = [&](float degrees, float distance, float lift) {
        left.grip = V{.2f, 1.15f, -.5f};
        right.grip = *left.grip + V{distance, lift, 0}.spin(degrees * pi / 180.f);
    };
    // A half-degree wobble and unequal hand heights leave the map steady.
    pose(179, .3f, 0);
    assert(step());
    pose(179.5f, .3f, .1f);
    for (int i = 0; i < 40; ++i)
        assert(step());
    assert(table.yaw == .7f && std::abs(table.scale - .05f) < .00001f);
    // Crossing the angle seam moves by two degrees, never a whole turn.
    pose(-179, .3f, -.1f);
    assert(step());
    assert(table.yaw > .7f && table.yaw < .7f + 2 * pi / 180.f);
    for (int i = 0; i < 40; ++i)
        assert(step());
    assert(std::abs(table.yaw - .7f - 2 * pi / 180.f) < .0001f);
    pose(170, .3f, 0);
    for (int i = 0; i < 40; ++i)
        assert(step());
    assert(std::abs(table.yaw - .7f + 9 * pi / 180.f) < .0001f);
    // With one hand above the other the bearing is ambiguous. Reappearing
    // fingertips or returning to a wide grip must not restart the gesture.
    const auto last = table.transform().m;
    pose(0, .02f, .35f);
    assert(!step() && gesture.untilRelease());
    left.grip.reset();
    right.grip.reset();
    assert(!step() && gesture.untilRelease());
    pose(90, .6f, 0);
    assert(!step() && table.transform().m == last);
    left = right = {};
    assert(!step() && !gesture.untilRelease());
}
static void pushPull() {
    TabletopGesture gesture;
    Inputs in = home();
    const V head{2, 1.6f, -1};
    Placement table{{}, {}, .05f, pi / 2};
    // Deliberately different from both the view direction and the map's north.
    const V axis{.6f, 0, -.8f}, side = cross(axis, up);
    const V level = head - up * .9f, hands = head + V{0, -.3f, -.48f};
    auto step = [&] { return gesture.update(in, true, .014f, 20.f, table); };
    auto move = [&](V shift) {
        for (auto hand : {LeftHand, RightHand}) {
            auto& pointer = in.pointers[hand];
            pointer.held = true;
            pointer.grip = hands + shift + V{hand == LeftHand ? -.16f : .16f, 0, 0};
            pointer.ray = Ray{*pointer.grip, (table.anchor - *pointer.grip).unit()};
        }
        return step();
    };
    auto check = [&](float push, float depth) {
        assert(move(axis * push));
        assert((table.anchor - level - axis * depth).length() < .00001f);
    };
    auto pickUp = [&](float depth) {
        in.pointers = {};
        assert(!step() && !gesture.untilRelease());
        in.head = head;
        table.anchor = level + axis * depth;
        check(0, depth);
    };
    pickUp(1.2f);
    in.head = in.head + side * .18f;
    in.forward = {1, 0, 0};
    // Looking and leaning elsewhere cannot steer a held model. Neither a
    // sideways hand movement nor lifting both hands changes table height.
    assert(move(side * .12f + up * .08f + axis * .21f));
    assert((table.anchor - level - axis * 1.41f).length() < .00001f);
    check(-.17f, 1.03f);
    assert(std::abs(table.scale - .05f) < .00001f && table.yaw == pi / 2);
    // A bad joint sample cancels the whole transform until both hands open.
    const auto last = table.transform().m;
    in.pointers[RightHand].grip->z = NAN;
    assert(!step() && gesture.untilRelease());
    assert(!move(axis * .12f) && table.transform().m == last);

    // Walking close to or away from a placed table must not snap it back on
    // pickup. Once inside reach, neither end of the range can be exceeded.
    pickUp(.32f);
    check(-.06f, .32f);
    check(.05f, .37f);
    check(.18f, .50f);
    check(-.12f, .45f);
    pickUp(3.12f);
    check(.06f, 3.12f);
    check(-.05f, 3.07f);
    check(-.18f, 2.94f);
    check(.12f, 3.f);
    in.pointers[LeftHand].ray->dir.x = NAN;
    assert(!step() && gesture.untilRelease());
    // Directly over the center with a vertical gaze, push along map north.
    in.forward = {0, -1, 0};
    pickUp(0);
    assert(move({.16f, 0, 0}));
    assert((table.anchor - level - V{.16f, 0, 0}).length() < .00001f);
}
static void twoHands() {
    World w(true, true);
    w.load(sample());
    w.snapshot(session());
    w.step(home(), .014f);
    auto start = w.placement;
    HandGestures hands[2];
    auto frame = [&](float span, bool left, bool right, bool loseLeft = false, float angle = 0,
                     V shift = {}) {
        auto in = home();
        for (int i : {0, 1}) {
            auto side = i ? RightHand : LeftHand;
            if (!i && loseLeft) {
                hands[i].cancel();
                continue;
            }
            V tip = in.head + V{0, -.30f, -.45f} + shift + V{(i ? 1 : -1) * span / 2, 0, 0}.spin(angle);
            in.pointers[side].ray = Ray{tip, (start.anchor - tip).unit()};
            hands[i].sample(in, side, {.index = i ? right : left}, .014f, tip);
        }
        w.step(in, .014f);
    };
    frame(.3f, false, false);
    // Distinct hand origins cast two visible rays before either pinch.
    int rays = 0;
    for (auto& line : w.pointers)
        if ((line.end - line.start).length() > .5f && std::abs(line.start.z + .45f) < .001f)
            rays++;
    assert(rays == 2);
    frame(.3f, true, false);
    assert(!w.holdingTable() && w.placement.scale == start.scale);
    frame(.3f, true, true);
    assert(w.holdingTable() && w.placement.scale == start.scale);
    for (int i = 0; i < 30; ++i)
        frame(.6f, true, true, false, pi / 4);
    assert(std::abs(w.placement.scale / start.scale - 2) < .001f);
    // The right side of the model follows the right pinch toward the wearer.
    V east = w.placement.world(start.origin + V{1, 0, 0}) - start.anchor;
    assert((east.unit() - V{1, 0, 1}.unit()).length() < .001f);
    assert(w.hud["hint"].get<string>().find("200%") != string::npos);
    assert((w.placement.anchor - start.anchor).length() < .0001f);
    for (int i = 0; i < 30; ++i)
        frame(.15f, true, true, false, -pi / 3, {.04f, .10f, -.20f});
    assert(std::abs(w.placement.scale / start.scale - .5f) < .001f);
    assert(std::abs(w.placement.yaw + pi / 3) < .001f);
    const V pushed = start.anchor + V{0, 0, -.20f};
    assert((w.placement.anchor - pushed).length() < .00001f);
    float lastYaw = w.placement.yaw;
    float last = w.placement.scale;
    frame(.5f, true, false);
    frame(.5f, true, true);
    assert(w.placement.scale == last && w.placement.yaw == lastYaw && !w.holdingTable());
    frame(.2f, false, false);
    frame(.2f, true, true);
    assert((w.placement.anchor - pushed).length() < .00001f);
    frame(.3f, true, true, false, .4f, {0, 0, .11f});
    assert(w.placement.scale > last && w.placement.yaw > lastYaw);
    const V pulled = pushed + V{0, 0, .11f};
    assert((w.placement.anchor - pulled).length() < .00001f);
    lastYaw = w.placement.yaw;
    last = w.placement.scale;
    frame(.4f, true, true, true);
    frame(.5f, true, true);
    assert(!w.holdingTable() && w.placement.scale == last && w.outbox.empty());
    assert(w.placement.yaw == lastYaw);
    assert((w.placement.anchor - pulled).length() < .00001f);
    frame(.3f, false, false);
    menu(w);
    assert(w.hud["tab"] == View); // No stray inspection from either first pinch.
    frame(.3f, true, true);
    frame(.6f, true, true);
    assert(w.placement.scale == last && !w.holdingTable());
    frame(.3f, false, false);
    menu(w);
    frame(.3f, true, false);
    frame(.3f, false, false);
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
    assert(w.display().center.z > 0);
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

// Read the complete overview key with the actual controller targets. Paging
// wraps to the first screen and leaves visibility, mode and geometry alone.
static Json visibleKey(World& w) {
    assert(w.hud["legendTab"] == true && w.hud["page"] == 0);
    assert(w.hud["tab"] == Details && w.hud["headline"] == "Visible layers");
    Json rows = Json::array();
    int count = w.hud["total"];
    for (int i = 0; i < count; ++i) {
        assert(w.hud["page"] == i);
        for (const auto& item : w.hud.value("legend", Json::array()))
            rows.push_back(item);
        if (count > 1)
            button(w, 27);
    }
    assert(w.hud["page"] == 0);
    return rows;
}

static V onLegend(const World& w, int key) {
    auto box = legendControl(key);
    auto q = w.legendDisplay();
    return q.center + q.right * ((box.x + box.w * .5f) / legendPixels.w - .5f) +
           q.top * (.5f - (box.y + box.h * .5f) / legendPixels.h);
}
static void pinnedLegend() {
    auto state = session();
    state["pins"][0]["color"] = "#a6caff";
    state["pins"][1]["color"] = "#559977";
    state["pins"][1]["points"].push_back({7, 5, 101});
    World w(true, true);
    w.load(sample());
    w.snapshot(state);
    w.step(home(), .01f);
    assert(!w.showLegend());
    const auto map = w.placement.transform().m;
    menu(w);
    button(w, 11);
    button(w, 14);
    auto rows = w.hud["legend"];
    button(w, ToggleLegend);
    assert(w.showLegend() && w.legendHud["legend"] == rows && w.legendHud["total"] == 2);
    assert(w.legendDisplay().center.y > w.display().center.y);
    // A second hand can aim at a swatch while the active hand rests over
    // the land, then either hand can take over by pointing at a control.
    auto hands = pointing(LeftHand, w.placement.anchor, false, false);
    w.step(hands, .014f);
    const V swatches = w.legendDisplay().center;
    hands.pointers[RightHand] = pointing(RightHand, swatches, false, false).pointers[RightHand];
    w.step(hands, .014f);
    assert((w.pointers.front().end - swatches).length() < .0001f && w.legendHud["hover"] == -1);
    hands.pointers[LeftHand] = pointing(LeftHand, onLegend(w, 26), false, false).pointers[LeftHand];
    w.step(hands, .014f);
    assert(w.legendHud["hover"] == 26 && w.legendHud["page"] == 0);
    hands.pointers[RightHand] = pointing(RightHand, onLegend(w, 27), true, true).pointers[RightHand];
    w.step(hands, .014f);
    assert(w.legendHud["hover"] == 27);
    w.step(home(), .014f);
    assert(w.legendHud["page"] == 1 && w.hud.contains("hint"));
    aim(w, onLegend(w, 26));
    assert(w.legendHud["page"] == 0);
    auto adjust = [&](Source source, int button, V delta) {
        const V start = onLegend(w, button);
        w.step(pointing(source, start, true, true), .014f);
        assert(w.legendHud["hover"] == button);
        w.step(pointing(source, start + delta, false, true), .014f);
        w.step(pointing(source, start + delta, false, false), .014f);
    };
    adjust(LeftHand, MovePanel, {-.85f, 0, 0});
    adjust(RightTouch, SizePanel, {.16f, -.06f, 0});
    assert(w.layout().legend.x < 0 && w.layout().legend.width > 1 && w.layout().legend.height > 1);
    assert(w.layout().strip == PanelShape{} && w.layout().panel == PanelShape{});
    assert(w.outbox.empty() && w.placement.transform().m == map);

    // Another hand reaching toward a panel during a map turn must not
    // activate it, toggle its visibility or dispatch the pending inspection.
    auto start = pointing(LeftHand, w.placement.anchor, true, true);
    w.step(start, .014f);
    start.pointers[LeftHand].click = false;
    start.pointers[RightHand] = pointing(RightHand, onLegend(w, ToggleLegend), true, true).pointers[RightHand];
    w.step(start, .014f);
    assert(w.holdingTable() && w.showLegend());
    w.step(home(), .014f);
    assert(w.showLegend() && w.hud.contains("hint"));
    auto saved = w.layout();
    auto old = saved.values();
    std::fill(old.begin() + 8, old.end(), NAN);
    assert(PanelLayout::restore(old) == PanelLayout{});
    World restored(true, true);
    restored.restoreLayout(PanelLayout::restore(saved.values()));
    restored.load(sample());
    restored.snapshot(state);
    restored.step(home(), .014f);
    assert(restored.showLegend() && restored.layout() == saved && restored.legendHud["legend"] == rows);
    aim(restored, onLegend(restored, 27));
    state["pins"] = state["people"] = Json::array();
    restored.snapshot(state);
    restored.step(home(), .014f);
    assert(restored.legendHud["page"] == 0 && restored.legendHud["legend"].size() == 1);
    // After a room update removes the second page, the disabled arrow must
    // yield to the other hand hovering over an available control.
    auto single = pointing(LeftHand, onLegend(restored, 27), false, false);
    restored.step(single, .014f);
    assert(restored.legendHud["hover"] == -1);
    single.pointers[RightHand] =
        pointing(RightHand, onLegend(restored, SizePanel), false, false).pointers[RightHand];
    restored.step(single, .014f);
    assert(restored.legendHud["hover"] == SizePanel);
    aim(restored, restored.placement.anchor);
    assert(!restored.showLegend() && restored.hud["tab"] == Details);
    button(restored, ResetLayout);
    button(restored, 30);
    assert(restored.showLegend() && restored.layout().legend == PanelLayout{}.legend);
    aim(restored, onLegend(restored, ToggleLegend));
    assert(!restored.showLegend());
    dock(restored, ToggleLegend);
    assert(restored.showLegend());
    state["sceneVersion"] = 2;
    restored.snapshot(state);
    restored.step(home(), .014f);
    assert(!restored.showLegend() && restored.legendHud.empty());
}
static void activeKeys() {
    auto scene = sample();
    auto& layers = scene["layers"];
    layers[0]["id"] = "boundary";
    layers[0]["color"] = "#80cc99";
    auto stream = layers[0];
    stream["id"] = "flow";
    stream["title"] = "Drainage";
    stream["note"] = "Synthetic flow threshold.";
    stream["color"] = "#54d9ff";
    auto edge = stream["paths"][0];
    edge["color"] = "#a6caff";
    stream["paths"].push_back(edge);
    layers.push_back(stream);
    auto soil = layers[0];
    soil["id"] = "soil";
    soil["title"] = "Soils";
    soil["visible"] = false;
    layers.push_back(soil);
    auto state = session();
    state["pins"] = Json::parse(R"([
        {"label":"Gate","color":"#f5e211","points":[[3,4,101]]},
        {"label":"Walk","color":"#69bacf","points":[[4,4,101],[6,7,101]]}
    ])");
    World w(true, true);
    w.load(scene);
    w.snapshot(state);
    w.step(home(), .01f);
    const auto placement = w.placement.transform().m;
    menu(w);
    button(w, 11);
    assert(w.hud["legendTab"] == true);
    button(w, 14);
    const auto rows = visibleKey(w);
    assert(w.hud["sub"] == "Drainage · Synthetic flow threshold.");
    assert(rows.size() == 7 && rows[0]["label"] == "Edges");
    assert(rows[1]["label"] == "Drainage · Modeled runoff");
    assert(rows[2]["label"] == "Drainage · Incomplete catchment");
    assert(rows[3]["label"] == "Pin · Gate" && rows[3]["color"] == 0xfff5e211u);
    assert(rows[4]["label"] == "Start flag · Walk" && rows[4]["symbol"] == "point");
    assert(rows[5]["symbol"] == "line" && rows[5]["color"] == 0xff69bacfu);
    assert(rows[6]["label"] == "Pointer · Test guest" && rows[6]["color"] == 0xff559977u);
    assert(w.layers[0].visible && w.layers[1].visible && !w.layers[2].visible);
    assert(w.placement.transform().m == placement && w.outbox.empty());
    button(w, 26);
    assert(w.hud["page"] == 1);
    state["pins"] = state["people"] = Json::array();
    w.snapshot(state);
    w.step(home(), .01f);
    assert(visibleKey(w).size() == 3 && w.hud["pages"] == false);
    button(w, 25);
    assert(w.hud["tab"] == Details && w.hud["headline"] == "Survey and sources");
    button(w, 11);
    button(w, 22); // Plan only
    button(w, 14);
    assert(visibleKey(w).size() == 1);
    auto back = home();
    back.back = true;
    w.step(back, .01f);
    assert(w.hud["tab"] == Layers);
    button(w, 23); // Water only
    assert(w.hud["page"] == flowPage);
    button(w, 26); // Return to Layers for the filtered legend.
    button(w, 14);
    assert(visibleKey(w).size() == 3);
    button(w, 24);
    button(w, 24); // Hide overlays
    button(w, 14);
    assert(visibleKey(w).empty() && !w.hud["story"].get<string>().empty());
    button(w, 24);
    button(w, 25); // Saved overlays
    button(w, 14);
    assert(visibleKey(w).size() == 3);
    auto resetScene = sample();
    resetScene["cover"] = Json::parse(R"({"source":"mapped","crowns":[[4,4,25,6,1,1]],"buildings":[]})");
    w.load(resetScene);
    w.snapshot(state);
    w.step(home(), .01f);
    assert(!w.hud.contains("legend") && w.outbox.empty());
    menu(w);
    button(w, 11);
    button(w, 14);
    assert(visibleKey(w).size() == 2);
    button(w, 10);
    button(w, 23);
    aim(w, w.placement.world({5, 101, 4}));
    aim(w, {0, 0, -2});
    aim(w, {10 * metres, 0, -2});
    assert(w.showVectors() && !w.showTerrain() && w.passthrough());
    menu(w);
    button(w, 11);
    button(w, 14);
    auto field = visibleKey(w);
    assert(field.size() == 3 && field[1]["label"] == "Reference flag A" && field[2]["label"] == "Reference flag B");
    assert(w.passthrough() && !w.showTerrain());
    state["sceneVersion"] = 2;
    state["status"] = "Access changed";
    w.snapshot(state);
    w.step(home(), .01f);
    assert(!w.showVectors() && !w.hud.contains("legend"));
}

static void legends() {
    auto scene = sample();
    auto& layer = scene["layers"][0];
    layer["color"] = "#103050";
    layer["note"] = "Synthetic edges.";
    auto path = layer["paths"][0];
    layer["paths"] = Json::array();
    for (auto color : {"#981122", "#981122", "#124680", "#337799", "#742105"}) {
        path["color"] = color;
        path["label"] = "Class " + to_string(layer["paths"].size());
        layer["paths"].push_back(path);
    }
    layer["pins"] = Json::parse(R"([
        {"label":"Gate","point":[1,1,101],"color":"#981122"},
        {"label":"Field check","point":[1,2,101]}
    ])");
    World w(true, true);
    w.load(scene);
    auto state = session();
    state["pins"] = state["people"] = Json::array();
    w.snapshot(state);
    w.step(home(), .01f);
    auto& edges = w.layers[0];
    assert(edges.legend.size() == 6 && edges.lines.size() == 5);
    assert(swatchColor(edges.lines[0].color) == 0xff981122u);
    assert(edges.markers[0].color == 0xff981122u && edges.markers[1].color == edges.color);
    assert(std::any_of(w.dynamic.begin(), w.dynamic.end(),
                       [](const auto& line) { return swatchColor(line.color) == 0xff981122u; }));
    menu(w);
    button(w, 11);
    button(w, 27);
    assert(w.hud["cells"][0]["color"] == 0xff981122u && w.hud["cells"][0]["accent"] == 0xff124680u);
    button(w, 20);
    button(w, 14);
    assert(w.hud["tab"] == Details && w.hud["headline"] == "Edges" && !edges.visible);
    assert(w.hud["legend"].size() == 4 && w.hud["legend"][0]["symbol"] == "line");
    assert(w.hud["legend"][0]["label"] == "Includes Class 0");
    for (int i = 0; i < 4; i++)
        assert(w.hud["legend"][i]["color"] == edges.legend[i].color);
    button(w, 27);
    assert(w.hud["legend"].size() == 2 && w.hud["legend"][0]["symbol"] == "point");
    assert(w.hud["legend"][0]["color"] == edges.markers[0].color);
    assert(w.hud["legend"][1]["color"] == edges.color);
    button(w, 24);
    assert(edges.visible && w.hud["legend"][0]["label"] == "Gate");
    button(w, 27);
    assert(!w.hud.contains("legend") && w.hud["story"] == "Synthetic edges.");
    button(w, 26);
    assert(w.hud["legend"].size() == 2 && w.outbox.empty());

    // Old saves only need the color on the toggle and their original record.
    w.load(sample());
    w.snapshot(session());
    w.step(home(), .01f);
    assert(w.layers[0].legend.size() == 1);
    assert(w.layers[0].legend[0].label == "Edges");
    assert(!w.hud.contains("legend"));
}

static void runoffGeometry() {
    Terrain terrain;
    terrain.build({10, 20, NAN, 30, 40, 50, 20, 31, 40, 50, 60, 70}, 6, 2, 50, 10);
    // Both endpoints of the middle line are supported. The crossing is not.
    Lines lines = {{{2, 90, 4}, {8, 94, 4}}, {{8, 94, 4}, {31, 87, 4}}, {{31, 87, 4}, {48, 80, 4}}};
    FlowModel flow;
    flow.add(lines, "Runoff", terrain);
    assert(flow.clipped && flow.reaches.size() == 2);
    assert(flow.reaches[0].length == 6 && flow.reaches[0].change == 4);
    assert(flow.reaches[1].length == 17 && flow.reaches[1].change == -7);
    assert(flow.reaches[0].profile.size() == 2 && flow.reaches[1].profile.front()[1] == 87);
    assert(flow.strips.front().sourceA == 90 && flow.strips.back().sourceB == 80);
    for (const auto& strip : flow.strips) {
        auto mid = (strip.start + strip.end) * .5f;
        auto ground = terrain.ground(mid.x, mid.z);
        assert(ground && std::abs(ground->y - mid.y) < .0001f);
        assert(strip.start.x >= 31 || strip.end.x <= 8);
        assert(strip.to > strip.from);
    }
    assert(!flow.select({18, 101, 4}, 1));
    InspectionCoverage coverage;
    coverage.build(terrain, 6, 2);
    // A wide aiming tolerance cannot snap from one side of a gap to the other.
    assert(!flow.select({8, 15, 4}, 40, coverage, 1));
    assert(flow.select({8, 15, 4}, 40, coverage, 0));
    assert(flow.select({40, 15, 4.1f}, .2f) && flow.pick->reach == 1);
    assert(std::abs(flow.pick->ground.y - terrain.ground(40, 4)->y) < .001f);
    assert(flow.point(0, 10).x == 8 && flow.point(1, 0).x == 31);
    assert(flow.face(true).x == 1 && flow.pick->ground.x == 31);
    // No native display geometry can manufacture a water line over a void.
    terrain.build({10, NAN, 10, 10}, 2, 2, 50, 10);
    FlowModel missing;
    missing.add(lines, "Runoff", terrain);
    assert(missing.strips.empty() && missing.reaches.empty());
    // Bound the number of display cuts even for arbitrarily long zigzags.
    Terrain flat;
    flat.build(std::vector<float>(506, 2), 253, 2, 252, 10);
    FlowModel budget;
    Lines zigzag(30000, {{0, 2, 5}, {252, 2, 5}});
    budget.add(zigzag, "Long path", flat);
    assert(budget.clipped && budget.strips.size() <= 90000);
    FlowModel detailed;
    Lines profile;
    for (int x = 0; x < 252; ++x)
        profile.push_back({{float(x), x == 91 ? 123.f : 2.f, 5}, {float(x + 1), x == 90 ? 123.f : 2.f, 5}});
    detailed.add(profile, "Trace", flat);
    detailed.finishProfiles();
    auto& samples = detailed.reaches.front().profile;
    assert(samples.size() <= 98 && samples.front()[0] == 0 && samples.back()[0] == 252);
    assert(std::is_sorted(samples.begin(), samples.end()));
    assert(std::find(samples.begin(), samples.end(), std::array<float, 2>{91, 123}) != samples.end());
}

static void runoff() {
    auto scene = sample();
    scene["layers"].push_back(Json::parse(R"({
      "id":"flow","title":"Drainage","visible":false,"color":"#54d9ff",
      "note":"Modeled runoff. Pale blue may miss inflow.","pins":[],
      "paths":[{"label":"Runoff 2 · max 1.2 ac · edge","color":"#a6caff",
      "points":[[1,10,110],[10,10,102],[19,10,104]]}]
    })"));
    World w(true, true);
    w.load(scene);
    auto viewer = session();
    viewer["role"] = "viewer";
    w.snapshot(viewer);
    w.step(home(), .01f);
    assert(!w.showFlow() && w.flow.phase == 0 && w.flow.reaches.size() == 1);
    assert((w.flow.strips.front().tint - rgb(0xffa6caff)).length() < .001f);
    menu(w);
    button(w, 28);
    int lesson = 0;
    while (guideCards[lesson].destination != Layers || guideCards[lesson].page != flowPage)
        ++lesson;
    for (int i = 0; i < lesson; ++i)
        button(w, 25);
    button(w, 24);
    assert(w.hud["tab"] == Layers && w.hud["page"] == flowPage);
    assert(!w.hud["cells"][1]["enabled"] && w.hud["cells"][3]["enabled"]);
    button(w, 11);
    button(w, 23); // Water only opens the playback controls.
    assert(w.showFlow() && !w.layers[0].visible && w.hud["page"] == flowPage);
    assert(w.flow.phase > 0 && w.hud["cells"][0]["text"] == "Drainage");
    button(w, 21);
    float frozen = w.flow.phase;
    button(w, 22);
    assert(w.flow.rate == 2 && !w.flow.playing && w.flow.phase == frozen);
    button(w, 21);
    assert(w.flow.phase > frozen);
    // Direct inspection follows the drawn reach even after another selection
    // shifted the profile page. Original path heights differ from the mesh.
    menu(w);
    aim(w, w.placement.world({7, 101, 6}));
    assert(w.hud["headline"] == "Terrain");
    const auto panel = w.display();
    aim(w, w.placement.world({6, 101, 10}));
    assert(w.hud["profileFor"] == 0 && w.hud["headline"] == "Runoff 2 · max 1.2 ac · edge");
    assert(w.hud["cells"][5]["text"] == "Close details");
    aim(w, w.placement.world({7, 101, 6}));
    assert(w.hud["headline"] == "Terrain" && !w.hud.contains("profileFor"));
    aim(w, w.placement.world({12, 101, 10}));
    assert(w.hud["profileFor"] == 0 && std::abs(w.hud["station"].get<float>() - 11.f) < .001f);
    assert((w.display().center - panel.center).length() < .001f && w.outbox.empty());
    button(w, 24);
    button(w, 24);
    assert(!w.flow.pick);
    button(w, 14); // Details follows the flow layer on this special page.
    assert(w.hud["headline"] == "Drainage");
    button(w, 11);
    button(w, 27);
    button(w, 23);
    aim(w, w.placement.world({7, 101, 6}));
    assert(!w.flow.pick);
    auto point = home();
    V hand = point.head + V{-.19f, -.3f, -.45f};
    point.pointers[LeftHand] = {Ray{hand, (w.placement.world({6, 101, 10}) - hand).unit()}, true};
    w.step(point, .014f);
    assert(w.flow.pick && w.flow.pick->reach == 0 && w.flow.pick->ground.y == 101);
    assert(w.hud["help"].get<string>().find("18 ft shown · ground -6 ft") != string::npos);
    auto before = w.placement.transform().m;
    dock(w, 2);
    assert(!w.passthrough() && w.flow.pick && w.placement.transform().m == before);
    menu(w);
    assert(w.hud["note"] == "Runoff 2 · max 1.2 ac · edge");
    button(w, 14);
    assert(w.hud["profileFor"] == 0 && std::abs(w.hud["station"].get<float>() - 5.f) < .001f);
    assert(w.flow.reaches.front().profile[1][1] == 102);
    button(w, 24);
    assert(w.hud["tab"] == Layers && w.hud["page"] == flowPage);
    button(w, 25);
    assert(!w.tabletop() && !w.fieldFlow() && !w.passthrough() && w.placement.scale == metres);
    assert((w.placement.offset({1, 0, 0}).unit() - home().forward).length() < .001f);
    menu(w);
    assert(w.hud["cells"][5]["text"] == "Start of reach");
    button(w, 25);
    assert(w.placement.origin.x == 1);
    auto back = home();
    back.back = true;
    w.step(back, .01f);
    assert(w.placement.transform().m == before && w.flow.pick);
    menu(w);
    button(w, 15);
    w.receiveVoice("ready");
    w.step(home(), .01f);
    for (const char* intent : {"pauseFlow", "playFlow"}) {
        button(w, 15);
        button(w, 20);
        w.receiveVoice(intent);
        w.step(home(), .01f);
        assert(w.hud["tab"] == Layers && w.hud["page"] == flowPage);
        assert(w.flow.playing == (std::string(intent) == "playFlow"));
    }
    button(w, 20);
    assert(!w.flow.pick && !w.showFlow());
    button(w, 20);
    button(w, 10);
    button(w, 23);
    aim(w, w.placement.world({5, 101, 4}));
    assert(!w.showFlow() && !w.showTerrain());
    aim(w, {0, 0, -2});
    aim(w, {10 * metres, 0, -2});
    assert(w.fieldFlow() && w.showFlow() && w.passthrough() && !w.showTerrain());
    w.interrupt();
    w.step(home(), .01f);
    assert(w.tabletop() && w.showFlow());
    viewer["sceneVersion"] = 2;
    w.snapshot(viewer);
    assert(!w.showFlow() && w.outbox.empty());
    w.load(sample());
    w.snapshot(session());
    w.step(home(), .01f);
    assert(w.flow.strips.empty() && w.flow.phase == 0 && w.flow.layer == -1);
    menu(w);
    button(w, 15);
    assert(!w.hud["cells"][4]["enabled"]);
    button(w, 28);
    for (int i = 0; i < lesson; ++i)
        button(w, 25);
    assert(!w.hud["cells"][4]["enabled"]);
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
    for (const auto& layer : w.layers) {
        for (const auto& line : layer.lines)
            assert(std::any_of(layer.legend.begin(), layer.legend.end(), [&](const Swatch& swatch) {
                return swatch.symbol == Symbol::Line && swatch.color == swatchColor(line.color);
            }));
        for (const auto& marker : layer.markers)
            assert(std::any_of(layer.legend.begin(), layer.legend.end(), [&](const Swatch& swatch) {
                return swatch.symbol == Symbol::Point && swatch.color == marker.color;
            }));
    }
    menu(w);
    button(w, 11);
    assert(w.hud["cells"][0]["color"] == swatchColor(CoverModel::leaf));
    button(w, 14);
    const auto rows = visibleKey(w);
    auto has = [](const Json& key, uint32_t color) {
        return std::any_of(key.begin(), key.end(), [=](const auto& row) {
            return row["symbol"] == "area" && row["color"] == color;
        });
    };
    assert(has(rows, swatchColor(CoverModel::leaf)));
    for (size_t i = 0; i < w.cover.blocks.size(); i += 3)
        if (w.cover.blocks[i].lift && w.cover.blocks[i + 1].lift && w.cover.blocks[i + 2].lift)
            assert(has(rows, swatchColor(w.cover.blocks[i].color)));
    button(w, 24);
    button(w, 20); // Hide trees, leaving roofs visible.
    button(w, 14);
    const auto withoutTrees = visibleKey(w);
    assert(!has(withoutTrees, swatchColor(CoverModel::leaf)));
    assert(has(withoutTrees, swatchColor(w.cover.blocks[0].color)));
    button(w, 24);
    button(w, 21);
    button(w, 14);
    assert(!has(visibleKey(w), swatchColor(w.cover.blocks[0].color)));
    assert(w.showFlow() && !w.flow.reaches.empty() && !w.flow.clipped);
    assert(w.flow.reaches.size() == w.layers[w.flow.layer].paths.size());
    auto longest = std::max_element(w.flow.reaches.begin(), w.flow.reaches.end(),
                                    [](const auto& a, const auto& b) { return a.length < b.length; });
    int id = int(longest - w.flow.reaches.begin());
    assert(w.flow.select(w.flow.point(id, 10), 1) && w.flow.pick->reach == id);
    assert(w.flow.nextStop() > 0);
    assert(w.flow.face(true).planar() > .99f && w.flow.pick->station > 10);
    std::cout << "Runoff: " << w.flow.reaches.size() << " reaches, " << w.flow.strips.size()
              << " display segments\n";
    auto hit = w.terrain.intersect({w.terrain.center + up * 3000, up * (-1)});
    assert(hit);
    std::cout << "Demo: " << w.terrain.vertices.size() << " vertices, " << w.terrain.indices.size() / 3
              << " triangles, " << w.layers.size() << " overlays\n";
}
int main(int argc, char** argv) {
    assert(argc == 2);
    geometry();
    terrainPatches();
    liveTable();
    liveDrawings();
    transitions();
    reach();
    panelLayout();
    panelCapture();
    handInput();
    headControl();
    turning();
    pushPull();
    twoHands();
    navigation();
    pinnedLegend();
    activeKeys();
    legends();
    runoffGeometry();
    runoff();
    demo(argv[1]);
    std::cout << "Spatial checks passed\n";
}

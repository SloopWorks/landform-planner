package com.sloopworks.landform;

import java.util.Locale;

/** Allow only explicit, local view actions. Never forward a transcript to the renderer or service. */
final class VoiceCommands {
    private VoiceCommands() {}

    static String parse(String text) {
        if (text == null || text.length() > 180) return "unknown";
        String request = text.toLowerCase(Locale.ROOT).replace(".", "")
            .replaceAll("[^a-z0-9]+", " ").trim()
            .replaceFirst("^(?:hey landform |landform )", "")
            .replaceFirst("^(?:can you |could you |would you )?(?:please )?", "")
            .replaceFirst(" please$", "");
        if (request.matches("pause (?:the )?(?:water flow|flow|runoff|drainage)")) return "pauseFlow";
        if (request.matches("(?:play|resume) (?:the )?(?:water flow|flow|runoff|drainage)")) return "playFlow";
        String topic = request.replaceFirst(
            "^(?:show me|show|open|turn on|display|enable|go to|switch to|enter|start|give me|summarize|summarise|what are|tell me about) ", "")
            .replaceFirst("^(?:the |my )", "")
            .replaceFirst(" (?:for (?:this|the|my) (?:property|study|project|land)|on this property)$", "")
            .replaceFirst(" (?:layer|overlay|map|mode)$", "");
        return switch (topic) {
            case "soil", "soils", "soil levels", "soil types", "soil layers", "soil profile" -> "soil";
            case "groundwater", "ground water", "groundwater levels", "ground water levels",
                 "water table", "wells", "aquifers" -> "groundwater";
            case "geodata sources", "geo data sources", "data sources", "sources",
                 "property sources", "geographic data sources", "source summary",
                 "what sources are available", "what data sources are available" -> "sources";
            case "home", "go home", "recenter", "re center", "reset view", "reset the view",
                 "find my map", "bring back the map", "where is my map" -> "home";
            case "menu", "main menu", "controls" -> "menu";
            case "ar", "a r", "augmented reality", "passthrough", "pass through" -> "ar";
            case "vr", "v r", "virtual reality", "studio", "vr studio" -> "vr";
            case "keylines", "keyline", "key line", "key lines" -> "keylines";
            case "contours", "contour lines", "elevation contours" -> "contours";
            case "flow", "runoff", "run off", "drainage", "water flow" -> "flow";
            case "trees", "canopy", "tree canopy" -> "trees";
            case "buildings", "building footprints", "structures" -> "buildings";
            case "layers", "map layers", "layer controls" -> "layers";
            case "site model", "site models", "private 3d view", "private 3 d view" -> "site";
            case "help", "guide", "tutorial", "tour", "about", "getting started" -> "help";
            default -> "unknown";
        };
    }
}

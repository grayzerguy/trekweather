import com.onthegomap.planetiler.FeatureCollector;
import com.onthegomap.planetiler.FeatureMerge;
import com.onthegomap.planetiler.Planetiler;
import com.onthegomap.planetiler.Profile;
import com.onthegomap.planetiler.VectorTile;
import com.onthegomap.planetiler.config.Arguments;
import com.onthegomap.planetiler.geo.GeometryException;
import com.onthegomap.planetiler.reader.SourceFeature;
import com.onthegomap.planetiler.reader.osm.OsmElement;
import com.onthegomap.planetiler.reader.osm.OsmRelationInfo;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * שכבת טיולים מעל מפת הבסיס: שבילים מסומנים (יחסי route=hiking/foot ב-OpenStreetMap) עם צבע הסימון,
 * ונקודות עניין למטייל. נבנה עם Planetiler לקובץ PMTiles נפרד.
 * הרצה: java -cp planetiler.jar TrekTrails.java --osm-path=area.osm.pbf --output=trails.pmtiles
 */
public class TrekTrails implements Profile {

  private static final Map<String, String> COLORS = Map.ofEntries(
    Map.entry("red", "#d32f2f"), Map.entry("blue", "#1e63d0"), Map.entry("green", "#2e7d32"),
    Map.entry("black", "#111111"), Map.entry("yellow", "#f5c400"), Map.entry("orange", "#ef6c00"),
    Map.entry("purple", "#7b1fa2"), Map.entry("violet", "#7b1fa2"), Map.entry("brown", "#795548"),
    Map.entry("white", "#ffffff"), Map.entry("gray", "#757575"), Map.entry("grey", "#757575"),
    Map.entry("pink", "#e91e63"));
  static final String DEFAULT_COLOR = "#8e24aa";
  private static final Set<String> NETWORK_ORDER = Set.of("iwn", "nwn", "rwn", "lwn");

  record Route(long id, String name, String nameHe, String ref, String color, String network) implements OsmRelationInfo {}

  /** צבע הסימון: הצבע הראשון ב-osmc:symbol, ואם אין, התג colour. ערך לא מוכר מקבל צבע ברירת מחדל ולא ניחוש. */
  static String color(String symbol, String colour) {
    String[] candidates = { symbol == null ? "" : symbol.split(":")[0], colour == null ? "" : colour };
    for (String c : candidates) {
      String v = c.trim().toLowerCase();
      if (v.isEmpty()) continue;
      if (COLORS.containsKey(v)) return COLORS.get(v);
      if (v.matches("#[0-9a-f]{6}")) return v;
    }
    return DEFAULT_COLOR;
  }

  private static String clip(Object o, int max) {
    if (o == null) return null;
    String s = o.toString().replaceAll("\\p{Cntrl}", " ").trim();
    return s.isEmpty() ? null : s.length() > max ? s.substring(0, max) : s;
  }

  @Override
  public List<OsmRelationInfo> preprocessOsmRelation(OsmElement.Relation relation) {
    if (relation.hasTag("type", "route") && relation.hasTag("route", "hiking", "foot")) {
      String network = clip(relation.getTag("network"), 8);
      return List.of(new Route(relation.id(), clip(relation.getTag("name"), 80), clip(relation.getTag("name:he"), 80),
        clip(relation.getTag("ref"), 16), color(relation.getString("osmc:symbol"), relation.getString("colour")),
        network != null && NETWORK_ORDER.contains(network) ? network : null));
    }
    return null;
  }

  @Override
  public void processFeature(SourceFeature f, FeatureCollector features) {
    if (f.canBeLine()) {
      for (var info : f.relationInfo(Route.class)) {
        Route r = info.relation();
        boolean major = "iwn".equals(r.network()) || "nwn".equals(r.network());
        // על מה השביל המסומן עובר: דרך לרכב (track), כביש או דרך סלולה (road), או שביל הליכה (path)
        String on = f.hasTag("highway", "track") ? "track"
          : f.hasTag("highway", "path", "footway", "steps", "bridleway", "cycleway", "pedestrian", "via_ferrata") ? "path"
          : f.hasTag("highway") ? "road" : "path";
        features.line("trail")
          .setAttr("on", on)
          .setAttr("color", r.color())
          .setAttr("name", r.nameHe() != null ? r.nameHe() : r.name())
          .setAttr("name_int", r.name())
          .setAttr("ref", r.ref())
          .setAttr("network", r.network())
          .setAttr("route", r.id())
          .setMinZoom(major ? 7 : 10)
          .setMinPixelSize(0)
          .setBufferPixels(8);
      }
    }
    // דרכי עפר ושבילים לא מסומנים. במפת הבסיס הם מופיעים רק מזום 14; כאן הם נוספים לזום 11 עד 13.
    if (f.canBeLine() && f.hasTag("highway", "track", "path", "bridleway") && !f.hasTag("access", "private", "no")) {
      boolean track = f.hasTag("highway", "track");
      // דרך קשה או לרכב שטח בלבד: נשמרת גם בזום 14, כדי לסמן אותה מעל מפת הבסיס
      boolean rough = track && (f.hasTag("tracktype", "grade4", "grade5") || f.hasTag("4wd_only", "yes", "recommended")
        || f.hasTag("smoothness", "very_bad", "horrible", "very_horrible", "impassable"));
      // דרך עפר טובה, עבירה לרכב רגיל: לפי דירוג הדרך, החלקות או סוג המשטח. בלי אף אחד מהתגים האלה הדרך נשארת "לא מדורגת".
      boolean good = track && !rough && (f.hasTag("tracktype", "grade1", "grade2") || f.hasTag("smoothness", "excellent", "good", "intermediate")
        || f.hasTag("surface", "paved", "asphalt", "concrete", "compacted", "fine_gravel", "gravel"));
      features.line("way")
        .setAttr("kind", track ? "track" : "path")
        .setAttr("rough", rough ? 1 : null)
        .setAttr("good", good ? 1 : null)
        .setZoomRange(track ? 11 : 12, rough || good ? 14 : 13)
        .setMinPixelSize(0)
        .setBufferPixels(4);
    }
    // כביש קטן לא סלול (לא highway=track): דרך עפר לרכב רגיל
    if (f.canBeLine() && f.hasTag("highway", "unclassified", "residential", "service", "tertiary", "road") && !f.hasTag("access", "private", "no")
      && f.hasTag("surface", "unpaved", "compacted", "fine_gravel", "gravel", "dirt", "ground", "earth", "sand", "pebblestone")) {
      features.line("way").setAttr("kind", "track").setAttr("good", 1).setZoomRange(11, 14).setMinPixelSize(0).setBufferPixels(4);
    }
    // מצוקים: הצד הנמוך מימין לכיוון הקו, לפי המוסכמה של OpenStreetMap
    if (f.canBeLine() && f.hasTag("natural", "cliff")) {
      features.line("cliff").setZoomRange(12, 14).setMinPixelSize(0).setBufferPixels(4);
    }
    // שמורות טבע וגנים לאומיים, ושטחים צבאיים, כפי שהם ממופים ב-OpenStreetMap (לא שכבה רשמית)
    if (f.canBePolygon()) {
      String area = f.hasTag("landuse", "military") || f.hasTag("military", "danger_area", "range", "training_area") ? "military"
        : f.hasTag("leisure", "nature_reserve") || f.hasTag("boundary", "national_park", "protected_area") ? "protected" : null;
      if (area != null) {
        String name = clip(f.getTag("name:he") != null ? f.getTag("name:he") : f.getTag("name"), 80);
        features.polygon("area").setAttr("kind", area).setAttr("name", name).setMinZoom(9).setMinPixelSize(2).setBufferPixels(4);
        if (name != null) features.pointOnSurface("area_label").setAttr("kind", area).setAttr("name", name).setMinZoom(11).setBufferPixels(64);
      }
    }
    if (f.isPoint() || (f.canBePolygon() && f.hasTag("amenity", "parking"))) {
      String kind = poiKind(f);
      if (kind != null) {
        var p = (f.isPoint() ? features.point("hike_poi") : features.pointOnSurface("hike_poi"))
          .setAttr("kind", kind)
          .setAttr("name", clip(f.getTag("name:he") != null ? f.getTag("name:he") : f.getTag("name"), 80))
          .setMinZoom(kind.equals("peak") || kind.equals("hut") ? 11 : kind.equals("parking") ? 13 : 12)
          .setBufferPixels(32);
        Object ele = f.getTag("ele");
        if (ele != null && ele.toString().matches("-?\\d{1,4}(\\.\\d+)?")) p.setAttr("ele", Math.round(Double.parseDouble(ele.toString())));
        if (kind.equals("spring") || kind.equals("water")) {
          p.setAttr("drinkable", clip(f.getTag("drinking_water"), 12));
          p.setAttr("seasonal", clip(f.getTag("seasonal"), 12));
        }
      }
    }
  }

  static String poiKind(SourceFeature f) {
    if (f.hasTag("natural", "spring")) return "spring";
    if (f.hasTag("amenity", "drinking_water") || f.hasTag("man_made", "water_tap")) return "water";
    if (f.hasTag("natural", "peak", "volcano")) return "peak";
    if (f.hasTag("natural", "saddle") || f.hasTag("mountain_pass", "yes")) return "saddle";
    if (f.hasTag("natural", "cave_entrance")) return "cave";
    if (f.hasTag("waterway", "waterfall")) return "waterfall";
    if (f.hasTag("tourism", "viewpoint")) return "viewpoint";
    if (f.hasTag("tourism", "camp_site")) return "camp";
    if (f.hasTag("tourism", "picnic_site")) return "picnic";
    if (f.hasTag("tourism", "alpine_hut", "wilderness_hut")) return "hut";
    if (f.hasTag("amenity", "shelter")) return "shelter";
    if (f.hasTag("information", "guidepost")) return "guidepost";
    if (f.hasTag("amenity", "parking") && !f.hasTag("access", "private", "no", "customers", "permit") && !f.hasTag("parking", "underground", "street_side", "lane")) return "parking";
    return null;
  }

  @Override
  public List<VectorTile.Feature> postProcessLayerFeatures(String layer, int zoom, List<VectorTile.Feature> items) throws GeometryException {
    if ("trail".equals(layer)) {
      // מאחד מקטעים רצופים של אותו שביל ומפשט לפי רמת הזום
      return FeatureMerge.mergeLineStrings(items, 0, zoom >= 14 ? 0.0 : 0.15, 8);
    }
    if ("way".equals(layer)) return FeatureMerge.mergeLineStrings(items, 0.5, 0.2, 4);
    return items;
  }

  @Override
  public String name() {
    return "TrekWeather hiking overlay";
  }

  @Override
  public String description() {
    return "Marked hiking trails and hiker points of interest from OpenStreetMap";
  }

  @Override
  public String attribution() {
    return "<a href=\"https://www.openstreetmap.org/copyright\" target=\"_blank\">&copy; OpenStreetMap contributors</a>";
  }

  public static void main(String[] args) throws Exception {
    Arguments arguments = Arguments.fromArgsOrConfigFile(args);
    String area = arguments.getString("area", "geofabrik area to download", "israel-and-palestine");
    Planetiler.create(arguments)
      .setProfile(new TrekTrails())
      .addOsmSource("osm", Path.of("data", "sources", area + ".osm.pbf"), "geofabrik:" + area)
      .overwriteOutput(Path.of("data", "trails.pmtiles"))
      .run();
  }
}

import navigation as nav


def test_nsw_symbols():
    assert nav.decode("311")[:3] == ("pile", "port", "r")
    assert nav.decode("202") == ("pole", "stbd", None, "top")
    assert nav.decode("503")[:3] == ("pillar", "stbd", "g")
    assert nav.decode("564")[:3] == ("can", "west", "")
    assert nav.decode("358") == ("lead", "lead", "b", "down")
    assert nav.decode("482")[:2] == ("mooring", "public")
    assert nav.decode("999") is None


def test_several_lights_share_what_is_said_once():
    lights = nav.lights_of({"seamark:light:character": "Iso", "seamark:light:1:colour": "red", "seamark:light:1:sector_start": "10", "seamark:light:1:sector_end": "20", "seamark:light:2:colour": "green"})
    assert lights == [{"character": "Iso", "colour": "red", "from": 10, "to": 20}, {"character": "Iso", "colour": "green"}]


def test_no_anchoring_area():
    form, kind, more = nav.from_osm("w", {"seamark:type": "restricted_area", "seamark:restricted_area:restriction": "no_anchoring;no_fishing", "seamark:name": "Reef"})
    assert (form, kind, more["name"]) == ("area", "noanchor", "Reef")
    assert nav.from_osm("w", {"seamark:type": "restricted_area", "seamark:restricted_area:restriction": "no_entry;no_anchoring"})[1] == "restricted"


def test_mooring_area_is_not_an_anchorage():
    assert nav.from_osm("w", {"seamark:type": "anchorage", "seamark:anchorage:category": "small_craft_mooring"})[1] == "moorings"
    assert nav.from_osm("w", {"seamark:type": "anchorage"})[1] == "anchorage"


def test_simplify_keeps_corners_and_closes():
    line = [(0, 0), (0.5, 0.000001), (1, 0), (1, 1), (0, 1), (0, 0)]
    assert nav.simplify(line, 0.0001) == [(0, 0), (1, 0), (1, 1), (0, 1), (0, 0)]


def test_steps_add_back_up():
    line, x, y, out = [(151.12345, -33.5), (151.2, -33.6)], 0, 0, []
    flat = nav.steps(line)
    for i in range(0, len(flat), 2):
        x, y = x + flat[i], y + flat[i + 1]
        out.append((x / 1e5, y / 1e5))
    assert out == line


def test_near():
    n = nav.Near()
    n.add([151.0, -33.0], "a")
    assert n.within([151.0003, -33.0], 40)[0][1] == "a"
    assert n.within([151.001, -33.0], 40) == []

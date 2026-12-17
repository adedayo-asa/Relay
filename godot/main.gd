extends Node3D
## Relay 3D (Godot 4). Two modes:
##   LIVE  - connects to the Relay backend WebSocket (same feed as the phones). When a VAR check starts
##           from live commentary, the incident appears here, animated, with the stage and decision.
##           Positions are ESTIMATED from commentary (key players highlighted; other players greyed out
##           show a typical shape from a real Euro 2024 incident).
##   REAL  - a real Euro 2024 incident at exact StatsBomb 360 positions (incident.json).
##
## Controls: drag rotate, scroll/pinch zoom, 1 broadcast, 2 top, 3 behind goal, 4 referee's eye,
## Space auto-orbit, L live, R real incident. Backend URL: env RELAY_WS (default ws://127.0.0.1:8000/ws).

const K := 0.9144 # yards -> metres
const HIGHLIGHT := Color(1.0, 0.82, 0.4)
const STAGE_LABELS := {
	"check": "VAR CHECK IN PROGRESS", "on_field_review": "ON-FIELD REVIEW RECOMMENDED",
	"at_monitor": "REFEREE AT THE MONITOR", "decision": "DECISION",
}
const KITS := {
	"real": {
		"attack": {"shirt": "checks", "shorts": Color(1, 1, 1), "socks": Color(0.8, 0.07, 0.15)},
		"defence": {"shirt": Color(0.05, 0.25, 0.65), "shorts": Color(1, 1, 1), "socks": Color(0.05, 0.25, 0.65)},
	},
	"live": {
		"attack": {"shirt": Color(0.97, 0.97, 0.97), "shorts": Color(0.07, 0.07, 0.07), "socks": Color(0.97, 0.97, 0.97)},
		"defence": {"shirt": Color(0.78, 0.06, 0.18), "shorts": Color(1, 1, 1), "socks": Color(0.78, 0.06, 0.18)},
	},
	"keeper": {"shirt": Color(0.95, 0.8, 0.1), "shorts": Color(0.1, 0.1, 0.1), "socks": Color(0.95, 0.8, 0.1)},
}

var real_data
var live_incident = null
var mode := "real"
var layer: Node3D # rebuilt for each incident
var figures: Array = [] # {root, tilt, arm, data, prev}
var ball_node: MeshInstance3D
var ball_path: Array = []
var duration := 5.0
var key_moment := 2.8
var t := 0.0
var hold := 0.0
var focus := Vector3.ZERO
var cam: Camera3D
var yaw := -0.9
var pitch := 0.42
var dist := 24.0
var auto_orbit := true
var dragging := false
var mats := {}
var ui_title: Label
var ui_body: Label
var ui_stage: Label
var ui_conn: Label
var ws := WebSocketPeer.new()
var ws_url := "ws://127.0.0.1:8000/ws"
var ws_retry := 0.0
var last_scene_key := ""


func w(x: float, y: float, h: float = 0.0) -> Vector3:
	return Vector3((x - 60.0) * K, h, (y - 40.0) * K)


func mat(c: Color, emissive := false, alpha := 1.0) -> StandardMaterial3D:
	var key := "%s%s%s" % [c.to_html(), emissive, alpha]
	if mats.has(key):
		return mats[key]
	var m := StandardMaterial3D.new()
	m.albedo_color = Color(c.r, c.g, c.b, alpha)
	m.roughness = 0.8
	if alpha < 1.0:
		m.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
	if emissive:
		m.emission_enabled = true
		m.emission = c
		m.emission_energy_multiplier = 1.5
	mats[key] = m
	return m


func checks_mat() -> StandardMaterial3D:
	if mats.has("checks"):
		return mats["checks"]
	var img := Image.create(8, 8, false, Image.FORMAT_RGB8)
	for i in 8:
		for j in 8:
			img.set_pixel(i, j, Color(0.85, 0.08, 0.15) if (i + j) % 2 == 0 else Color(1, 1, 1))
	var m := StandardMaterial3D.new()
	m.albedo_texture = ImageTexture.create_from_image(img)
	m.texture_filter = BaseMaterial3D.TEXTURE_FILTER_NEAREST
	mats["checks"] = m
	return m


func add_mesh(mesh: Mesh, m: Material, pos: Vector3, parent: Node3D = self, rot := Vector3.ZERO) -> MeshInstance3D:
	var mi := MeshInstance3D.new()
	mi.mesh = mesh
	mi.material_override = m
	mi.position = pos
	mi.rotation = rot
	parent.add_child(mi)
	return mi


func box(size: Vector3) -> BoxMesh:
	var b := BoxMesh.new()
	b.size = size
	return b


func _ready() -> void:
	var env_url := OS.get_environment("RELAY_WS")
	if env_url != "":
		ws_url = env_url
	real_data = JSON.parse_string(FileAccess.get_file_as_string("res://incident.json"))
	build_environment()
	build_pitch()
	build_stands()
	build_ui()
	cam = Camera3D.new()
	cam.fov = 40
	add_child(cam)
	show_real()
	ws.connect_to_url(ws_url)


# ================================================================= static world
func build_environment() -> void:
	var env := Environment.new()
	env.background_mode = Environment.BG_COLOR
	env.background_color = Color(0.04, 0.06, 0.09)
	env.ambient_light_source = Environment.AMBIENT_SOURCE_COLOR
	env.ambient_light_color = Color(0.75, 0.8, 0.9)
	env.ambient_light_energy = 0.6
	env.tonemap_mode = Environment.TONE_MAPPER_FILMIC
	env.fog_enabled = true
	env.fog_light_color = Color(0.04, 0.06, 0.09)
	env.fog_density = 0.004
	var we := WorldEnvironment.new()
	we.environment = env
	add_child(we)
	var sun := DirectionalLight3D.new()
	sun.rotation_degrees = Vector3(-55, -35, 0)
	sun.light_energy = 1.3
	sun.shadow_enabled = true
	sun.directional_shadow_max_distance = 120.0
	add_child(sun)


func seg(x0: float, y0: float, x1: float, y1: float) -> void:
	var a := w(x0, y0, 0.012)
	var b := w(x1, y1, 0.012)
	var mi := add_mesh(box(Vector3(a.distance_to(b), 0.01, 0.12)), mat(Color(1, 1, 1)), (a + b) / 2.0)
	mi.rotation.y = -atan2(b.z - a.z, b.x - a.x)


func arc(cx: float, cy: float, r: float, a0: float, a1: float, n := 32) -> void:
	for i in n:
		var t0 := a0 + (a1 - a0) * i / n
		var t1 := a0 + (a1 - a0) * (i + 1) / n
		seg(cx + r * cos(t0), cy + r * sin(t0), cx + r * cos(t1), cy + r * sin(t1))


func build_pitch() -> void:
	for i in 14:
		var c := Color(0.17, 0.48, 0.2) if i % 2 == 0 else Color(0.2, 0.54, 0.23)
		add_mesh(box(Vector3(130.0 * K / 14.0, 0.02, 92 * K)), mat(c), Vector3((-65.0 + 130.0 * (i + 0.5) / 14.0) * K, -0.01, 0))
	for s in [[0, 0, 120, 0], [120, 0, 120, 80], [120, 80, 0, 80], [0, 80, 0, 0], [60, 0, 60, 80],
			[102, 18, 120, 18], [102, 18, 102, 62], [102, 62, 120, 62], [114, 30, 120, 30], [114, 30, 114, 50], [114, 50, 120, 50],
			[18, 18, 0, 18], [18, 18, 18, 62], [18, 62, 0, 62], [6, 30, 0, 30], [6, 30, 6, 50], [6, 50, 0, 50]]:
		seg(s[0], s[1], s[2], s[3])
	arc(60, 40, 10, 0, TAU, 48)
	arc(108, 40, 10, PI * 0.705, PI * 1.295, 16)
	arc(12, 40, 10, -PI * 0.295, PI * 0.295, 16)
	for sx in [12, 108]:
		var spot := CylinderMesh.new()
		spot.top_radius = 0.18
		spot.bottom_radius = 0.18
		spot.height = 0.02
		add_mesh(spot, mat(Color(1, 1, 1)), w(sx, 40, 0.015))
	for gx in [0.0, 120.0]:
		var dir := -1.0 if gx == 0.0 else 1.0
		for gy in [36.3, 43.7]:
			var post := CylinderMesh.new()
			post.top_radius = 0.06
			post.bottom_radius = 0.06
			post.height = 2.44
			add_mesh(post, mat(Color(1, 1, 1)), w(gx, gy, 1.22))
		var bar := CylinderMesh.new()
		bar.top_radius = 0.06
		bar.bottom_radius = 0.06
		bar.height = 7.32
		add_mesh(bar, mat(Color(1, 1, 1)), w(gx, 40, 2.44), self, Vector3(PI / 2, 0, 0))
		add_mesh(box(Vector3(2.0, 2.44, 7.32)), mat(Color(1, 1, 1), false, 0.18), w(gx, 40, 1.22) + Vector3(dir * 1.0, 0, 0))


func build_stands() -> void:
	var crowd := mat(Color(0.12, 0.13, 0.17))
	for s in [[Vector3(0, 6, -48), 0.5], [Vector3(0, 6, 48), -0.5]]:
		var mi := add_mesh(box(Vector3(130, 12, 1)), crowd, s[0])
		mi.rotation.x = s[1]
	for x in [-62.0, 62.0]:
		var mi := add_mesh(box(Vector3(1, 12, 90)), crowd, Vector3(x, 6, 0))
		mi.rotation.z = 0.5 * sign(x)


# ================================================================= figures
func build_figure(p: Dictionary, kit: Dictionary, ghost: bool) -> Dictionary:
	var alpha := 0.35 if ghost else 1.0
	var shirt_m: Material = checks_mat() if typeof(kit["shirt"]) == TYPE_STRING else mat(kit["shirt"], false, alpha)
	var skin := mat(Color(0.86, 0.68, 0.52), false, alpha)
	var root := Node3D.new()
	layer.add_child(root)
	var tilt := Node3D.new() # whole-body lean / fall, pivots at the feet
	root.add_child(tilt)
	var leg := CapsuleMesh.new()
	leg.radius = 0.085
	leg.height = 0.92
	for side in [-1.0, 1.0]:
		add_mesh(leg, mat(kit["socks"], false, alpha), Vector3(0.11 * side, 0.46, 0), tilt)
	add_mesh(box(Vector3(0.42, 0.26, 0.26)), mat(kit["shorts"], false, alpha), Vector3(0, 0.95, 0), tilt)
	add_mesh(box(Vector3(0.48, 0.62, 0.26)), shirt_m, Vector3(0, 1.36, 0), tilt)
	var arm_mesh := CapsuleMesh.new()
	arm_mesh.radius = 0.06
	arm_mesh.height = 0.62
	var arm_r: MeshInstance3D
	for side in [-1.0, 1.0]:
		var a := add_mesh(arm_mesh, shirt_m, Vector3(0.3 * side, 1.34, 0), tilt)
		if side > 0:
			arm_r = a
	var head := SphereMesh.new()
	head.radius = 0.12
	head.height = 0.24
	add_mesh(head, skin, Vector3(0, 1.82, 0), tilt)
	var highlighted: bool = p.get("key", false) or p.get("actor", false)
	if highlighted:
		var ring := TorusMesh.new()
		ring.inner_radius = 0.75
		ring.outer_radius = 0.95
		add_mesh(ring, mat(HIGHLIGHT, true), Vector3(0, 0.03, 0), root)
		var label := Label3D.new()
		label.text = str(p.get("name_label", p.get("label", "")))
		label.billboard = BaseMaterial3D.BILLBOARD_ENABLED
		label.font_size = 64
		label.pixel_size = 0.006
		label.outline_size = 12
		label.modulate = HIGHLIGHT
		label.position = Vector3(0, 2.5, 0)
		label.no_depth_test = true
		root.add_child(label)
	return {"root": root, "tilt": tilt, "arm": arm_r, "data": p, "prev": Vector2.ZERO}


func clear_layer() -> void:
	if layer:
		layer.queue_free()
	layer = Node3D.new()
	add_child(layer)
	figures.clear()
	ball_path.clear()


func add_ball(pos: Vector3) -> void:
	var ball := SphereMesh.new()
	ball.radius = 0.11
	ball.height = 0.22
	ball_node = add_mesh(ball, mat(Color(1, 1, 1)), pos, layer)


func dotted(points: Array) -> void:
	var dot := SphereMesh.new()
	dot.radius = 0.07
	dot.height = 0.14
	for i in range(points.size() - 1):
		var a := w(points[i][0], points[i][1], 0.08)
		var b := w(points[i + 1][0], points[i + 1][1], 0.08)
		var n := int(a.distance_to(b) / 1.2)
		for k in n:
			add_mesh(dot, mat(HIGHLIGHT, true), a.lerp(b, float(k) / max(1, n)), layer)


# ================================================================= REAL mode
func show_real() -> void:
	mode = "real"
	clear_layer()
	var d = real_data
	focus = w(d["focus"][0], d["focus"][1])
	for p in d["players"]:
		var pd: Dictionary = p.duplicate()
		pd["name_label"] = "%s\n(%s)" % [d["fouler"], d["defending_team"]]
		var kit: Dictionary = KITS["keeper"] if p["keeper"] else KITS["real"][p["team"]]
		var f := build_figure(pd, kit, false)
		f["root"].position = w(p["x"], p["y"])
		var to_ball: Vector3 = focus - f["root"].position
		f["root"].rotation.y = atan2(-to_ball.x, -to_ball.z)
		if p["actor"] and d["kind"] == "handball":
			f["arm"].rotation.z = deg_to_rad(70)
			f["arm"].position = Vector3(0.52, 1.52, 0)
			f["arm"].material_override = mat(HIGHLIGHT, true)
	add_ball(focus + Vector3(0, 1.5 if d["kind"] == "handball" else 0.11, 0))
	dotted(d["ball_path"])
	var verdict := "Penalty awarded" if d["penalty_awarded"] else "No penalty"
	ui_title.text = "REAL INCIDENT · %s" % d["title"]
	ui_stage.text = ""
	ui_body.text = "%s by %s (%s). %s to %s.\nExact player positions · StatsBomb 360 freeze frame" % [
		d["kind"].capitalize(), d["fouler"], d["defending_team"], verdict, d["attacking_team"]]


# ================================================================= LIVE mode
func show_live(inc) -> void:
	var sc = inc["scene"]
	var key := JSON.stringify([inc["id"], sc])
	mode = "live"
	if key != last_scene_key:
		last_scene_key = key
		clear_layer()
		focus = w(sc["focus"]["x"], sc["focus"]["y"])
		duration = float(sc["duration"])
		key_moment = float(sc["key_moment"])
		t = 0.0
		for p in sc["players"]:
			var kit: Dictionary = KITS["keeper"] if p.get("keeper", false) else KITS["live"][p["team"]]
			figures.append(build_figure(p, kit, not p.get("key", false)))
		add_ball(focus)
		ball_path = sc["ball"]
		var o = sc["overlay"]
		if o["type"] == "offside_line":
			add_mesh(box(Vector3(0.12, 0.02, 80 * K)), mat(Color(0.3, 0.8, 0.95), true), w(o["x"], 40, 0.02), layer)
		else:
			var ring := TorusMesh.new()
			ring.inner_radius = 1.5
			ring.outer_radius = 1.75
			add_mesh(ring, mat(HIGHLIGHT, true, 0.6), focus + Vector3(0, 0.03, 0), layer)
		yaw = -0.9
		auto_orbit = true
	update_live_text(inc)


func update_live_text(inc) -> void:
	ui_title.text = "LIVE · %s%s" % [inc["headline"], ("  %s'" % int(inc["minute"])) if inc.get("minute") != null else ""]
	var stage: String = inc["stage"]
	var dec = inc.get("decision")
	ui_stage.text = ("DECISION: %s" % str(dec["text"]).to_upper()) if dec != null else STAGE_LABELS.get(stage, stage)
	ui_stage.add_theme_color_override("font_color", HIGHLIGHT if dec != null else Color(1, 0.4, 0.45))
	var notes := ""
	for a in inc["scene"].get("assumptions", []):
		var line := str(a)
		notes += "\n• " + (line if line.begins_with("Assumed") else "Assumed: " + line)
	ui_body.text = "%s\nEstimated from live commentary (not tracking data) · confidence %s. Highlighted: players involved. Greyed: typical shape.%s" % [
		inc["what_happened"], inc["scene"].get("confidence", "medium"), notes]


func sample(path: Array, tt: float) -> Vector2:
	if tt <= float(path[0][0]):
		return Vector2(path[0][1], path[0][2])
	for i in range(1, path.size()):
		if tt <= float(path[i][0]):
			var t0 := float(path[i - 1][0])
			var k: float = (tt - t0) / max(0.0001, float(path[i][0]) - t0)
			return Vector2(path[i - 1][1], path[i - 1][2]).lerp(Vector2(path[i][1], path[i][2]), k)
	var last = path[path.size() - 1]
	return Vector2(last[1], last[2])


func animate_live(delta: float) -> void:
	if figures.is_empty():
		return
	if t >= duration:
		hold += delta
		if hold > 1.5:
			t = 0.0
			hold = 0.0
	else:
		var slow := 0.3 if abs(t - key_moment) < 0.6 else 1.0 # slow motion at the key moment
		t = min(duration, t + delta * slow)
	# Target positions, then push apart anyone overlapping (bodies can't pass through each other).
	var pos: Array = []
	for f in figures:
		pos.append(sample(f["data"]["path"], t))
	var near_key: bool = abs(t - key_moment) < 0.7
	for _iter in 3:
		for i in pos.size():
			for j in range(i + 1, pos.size()):
				var a: Dictionary = figures[i]["data"]
				var b: Dictionary = figures[j]["data"]
				var min_d := 0.8 if (near_key and a.get("key", false) and b.get("key", false) and a["team"] != b["team"]) else 1.3
				var d: Vector2 = pos[j] - pos[i]
				var l := d.length()
				if l < min_d:
					var n := d / l if l > 0.001 else Vector2(0, 1)
					var push := (min_d - l) / 2.0
					var wi := 0.2 if (a.get("key", false) and not b.get("key", false)) else (1.8 if (b.get("key", false) and not a.get("key", false)) else 1.0)
					pos[i] -= n * push * wi
					pos[j] += n * push * (2.0 - wi)
	for i in figures.size():
		var f: Dictionary = figures[i]
		var p: Dictionary = f["data"]
		var cur: Vector2 = pos[i]
		var vel: Vector2 = (cur - f["prev"]) / max(delta, 0.001)
		f["prev"] = cur
		f["root"].position = w(cur.x, cur.y)
		if vel.length() > 0.8:
			f["root"].rotation.y = lerp_angle(f["root"].rotation.y, atan2(-vel.x, -vel.y), min(1.0, delta * 8.0))
		var at: float = p.get("action_t", key_moment)
		var tilt: Node3D = f["tilt"]
		tilt.rotation.x = 0.0
		tilt.position.y = 0.0
		var action: String = p.get("action", "run")
		if action == "slide_tackle" or action == "tackle":
			var m: float = clamp((t - (at - 0.45)) / 0.45, 0.0, 1.0) * (1.0 - clamp((t - (at + 0.9)) / 0.7, 0.0, 1.0))
			tilt.rotation.x = 1.0 * m if action == "slide_tackle" else 0.2 * m
		elif action == "handball":
			var m2: float = clamp((t - (at - 0.5)) / 0.4, 0.0, 1.0)
			f["arm"].rotation.z = deg_to_rad(70) * m2
			f["arm"].position = Vector3(0.3 + 0.22 * m2, 1.34 + 0.18 * m2, 0)
			if m2 > 0.5:
				f["arm"].material_override = mat(HIGHLIGHT, true)
		elif action == "header":
			tilt.position.y = sin(PI * clamp((t - (at - 0.3)) / 0.6, 0.0, 1.0)) * 0.5
		if p.get("after") == "fall":
			var fall: float = clamp((t - (at + 0.05)) / 0.7, 0.0, 1.0)
			tilt.rotation.x = -1.45 * fall
	if ball_node and not ball_path.is_empty():
		var b := sample(ball_path, t)
		ball_node.position = w(b.x, b.y, 0.8 if b.x > 120.0 else 0.11)


# ================================================================= websocket
func poll_ws(delta: float) -> void:
	ws.poll()
	var state := ws.get_ready_state()
	if state == WebSocketPeer.STATE_OPEN:
		ui_conn.text = "● LIVE FEED CONNECTED"
		ui_conn.add_theme_color_override("font_color", Color(0.24, 0.86, 0.59))
		while ws.get_available_packet_count() > 0:
			handle_msg(JSON.parse_string(ws.get_packet().get_string_from_utf8()))
	elif state == WebSocketPeer.STATE_CLOSED:
		ui_conn.text = "○ live feed offline (%s)" % ws_url
		ui_conn.add_theme_color_override("font_color", Color(0.6, 0.65, 0.7))
		ws_retry -= delta
		if ws_retry <= 0.0:
			ws_retry = 2.0
			ws = WebSocketPeer.new()
			ws.connect_to_url(ws_url)


func handle_msg(msg) -> void:
	if msg == null:
		return
	var inc = null
	if msg["type"] == "snapshot":
		var list: Array = msg["state"]["incidents"]
		if not list.is_empty():
			inc = list[list.size() - 1]
	elif msg["type"] == "incident":
		inc = msg["incident"]
	if inc == null:
		return
	if live_incident != null and live_incident["id"] == inc["id"] and mode == "live":
		live_incident = inc
		show_live(inc) # rebuilds only if the scene changed; always refreshes stage/decision
	else:
		live_incident = inc
		show_live(inc) # a new VAR check takes over the screen


# ================================================================= UI + camera
func build_ui() -> void:
	var canvas := CanvasLayer.new()
	add_child(canvas)
	var panel := PanelContainer.new()
	panel.position = Vector2(16, 16)
	panel.custom_minimum_size = Vector2(430, 0)
	var style := StyleBoxFlat.new()
	style.bg_color = Color(0.04, 0.06, 0.09, 0.85)
	style.set_corner_radius_all(12)
	style.set_content_margin_all(14)
	panel.add_theme_stylebox_override("panel", style)
	var vb := VBoxContainer.new()
	panel.add_child(vb)
	ui_conn = Label.new()
	ui_conn.add_theme_font_size_override("font_size", 14)
	ui_title = Label.new()
	ui_title.add_theme_font_size_override("font_size", 19)
	ui_title.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	ui_title.custom_minimum_size = Vector2(410, 0)
	ui_stage = Label.new()
	ui_stage.add_theme_font_size_override("font_size", 18)
	ui_body = Label.new()
	ui_body.add_theme_font_size_override("font_size", 13)
	ui_body.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	ui_body.custom_minimum_size = Vector2(410, 0)
	var hint := Label.new()
	hint.text = "Drag rotate · Scroll zoom · 1 Broadcast 2 Top 3 Behind goal 4 Referee · Space orbit · L live · R real incident"
	hint.add_theme_font_size_override("font_size", 12)
	hint.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	hint.custom_minimum_size = Vector2(410, 0)
	hint.add_theme_color_override("font_color", Color(0.6, 0.65, 0.7))
	for l in [ui_conn, ui_title, ui_stage, ui_body, hint]:
		vb.add_child(l)
	canvas.add_child(panel)


func update_camera() -> void:
	var target := focus + Vector3(0, 1.0, 0)
	cam.position = target + Vector3(cos(pitch) * sin(yaw), sin(pitch), cos(pitch) * cos(yaw)) * dist
	cam.look_at(target, Vector3.UP)


func preset(y: float, p: float, d: float) -> void:
	yaw = y
	pitch = p
	dist = d
	auto_orbit = false


func _process(delta: float) -> void:
	poll_ws(delta)
	if mode == "live":
		animate_live(delta)
	if auto_orbit:
		yaw += delta * 0.18
	update_camera()


func _unhandled_input(event: InputEvent) -> void:
	if event is InputEventMouseButton:
		if event.button_index == MOUSE_BUTTON_LEFT:
			dragging = event.pressed
			if event.pressed:
				auto_orbit = false
		elif event.button_index == MOUSE_BUTTON_WHEEL_UP and event.pressed:
			dist = max(6.0, dist * 0.9)
		elif event.button_index == MOUSE_BUTTON_WHEEL_DOWN and event.pressed:
			dist = min(80.0, dist * 1.1)
	elif event is InputEventMouseMotion and dragging:
		yaw -= event.relative.x * 0.006
		pitch = clamp(pitch + event.relative.y * 0.004, 0.08, 1.5)
	elif event is InputEventScreenDrag:
		auto_orbit = false
		yaw -= event.relative.x * 0.006
		pitch = clamp(pitch + event.relative.y * 0.004, 0.08, 1.5)
	elif event is InputEventMagnifyGesture:
		dist = clamp(dist / event.factor, 6.0, 80.0)
	elif event is InputEventKey and event.pressed:
		match event.keycode:
			KEY_1: preset(-0.9, 0.42, 24.0)
			KEY_2: preset(0.0, 1.5, 40.0)
			KEY_3: preset(PI / 2, 0.25, 22.0)
			KEY_4: preset(-PI / 2 + 0.3, 0.12, 14.0)
			KEY_SPACE: auto_orbit = not auto_orbit
			KEY_R: show_real()
			KEY_L:
				if live_incident != null:
					last_scene_key = ""
					show_live(live_incident)

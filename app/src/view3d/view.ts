// SPDX-License-Identifier: AGPL-3.0-or-later
// A board in 3D on a canvas (M13, plans/roadmap-push.md): three.js draws the core's scene (scene.ts) and the footprints'
// models (models.ts). It draws only when something changed. The light and what the metal mirrors stay with the
// viewer, as if the board was turned in the hand: neither side is ever in the dark.

import {
  AmbientLight,
  BackSide,
  Box3 as ThreeBox,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  DirectionalLight,
  DoubleSide,
  FrontSide,
  Group,
  InstancedMesh,
  LineSegments,
  LineBasicMaterial,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  NeutralToneMapping,
  type Object3D,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Raycaster,
  Scene,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
  type Intersection,
  type Material,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { directionOf, distanceTo, ease, fitDistance, flipped, nearestTurn, POLE, toCamera, VIEWS, type Box3, type Direction, type StandardView, type Vec3 } from "./camera";
import type { Embedded } from "./model-source";
import { ModelProblem, type Models } from "./models";
import type { PeerLines } from "./peers";
import { extrude, ringGroups, type BoardScene, type Faces, type MeshData, type Rgba, type SceneFootprint, type ScenePart } from "./scene";

export type Projection = "perspective" | "orthographic";
export type Grid = 0 | 1 | 2.5 | 5 | 10;

/** Above the board's faces and what is printed on them, mm. */
const SHEET_LIFT = 0.07;

/** What is shown. */
export interface Shown {
  board: boolean;
  mask: boolean;
  silk: boolean;
  paste: boolean;
  /** The parts, by how they are mounted (KiCad's footprint types). */
  tht: boolean;
  smd: boolean;
  other: boolean;
  /** Parts marked Do Not Populate, and those kept out of the position files. */
  dnp: boolean;
  notInPos: boolean;
  /** The box around each model (KiCad's Model Bounding Boxes). */
  boxes: boolean;
  /** A see-through block where a part's model couldn't be loaded. */
  missing: boolean;
  /** Lines every so many millimeters (0: none). */
  grid: Grid;
}

export const SHOWN: Readonly<Shown> = { board: true, mask: true, silk: true, paste: false, tht: true, smd: true, other: true, dnp: false, notInPos: true, boxes: false, missing: true, grid: 0 };

/** How loading the models went so far. */
export interface ModelsState {
  /** Files wanted, and those done with (loaded or not there). */
  total: number;
  done: number;
  /** The files that aren't shown: why, and the parts they are for. */
  missing: { file: string; why: string; references: string[]; ids: string[] }[];
  /** Some of them may be there later (the library couldn't be reached): retry() asks again. */
  retry: boolean;
}

export interface CameraState {
  projection: Projection;
  direction: Direction;
  /** The middle of the view, mm, and the distance to it. */
  target: Vec3;
  distance: number;
  /** The distance, where 1 has the board just fill the view: what a view of another shape goes by. */
  span?: number;
}

export interface Board3DEvents {
  /** The camera turned, or moved. */
  onCamera?(d: Direction): void;
  /** The user is done moving it. */
  onRest?(): void;
  onModels?(state: ModelsState): void;
  /** The pointer is over footprint @a id (null: over none). */
  onHover?(footprint: SceneFootprint | null): void;
  /** The pointer is over this point of a part or of the board, mm (null: over neither). */
  onPoint?(at: Vec3 | null): void;
  /** The view was drawn: what is laid over it goes with it. */
  onDrawn?(): void;
  /** A click on @a footprint (null: beside every part), with Shift or Ctrl held for @a add. */
  onPick?(footprint: SceneFootprint | null, add: boolean): void;
}

/** Half of the perspective view's height. */
export const HALF_ANGLE = (17 * Math.PI) / 180;
const TURN_MS = 380;
/** From this far (CameraState's span), the whole board counts as in view. */
const WHOLE = 0.95;

const COPPER: Rgba = [0.75, 0.47, 0.25, 1];
const BOXES = 0x38bdf8;
const MISSING = 0xf5a524;

/** The corners of a box from its lowest one along its sides, and the pairs of them that its edges join. */
const CORNERS = [0, 1, 2, 3, 4, 5, 6, 7];
const EDGES = CORNERS.flatMap((a) => [1, 2, 4].filter((side) => !(a & side)).map((side) => [a, a | side] as const));

/** Where one file's model goes, at one opacity. */
interface ModelPlaces {
  file: string;
  embedded?: Embedded;
  opacity: number;
  places: Matrix4[];
  /** The footprint of each place (an index into the scene's). */
  footprints: number[];
}

/** The instances of one file's meshes at one opacity, and which of them are shown. */
interface ModelGroup {
  meshes: InstancedMesh[];
  /** Each instance's place, and its footprint (an index into the scene's). */
  places: Matrix4[];
  footprints: number[];
  /** The mesh's own place in its file. */
  own: Matrix4[];
  /** The box around all of the file, in the model's millimeters. */
  box: ThreeBox;
  /** The footprint of each instance drawn now. */
  drawn: number[];
}

/** @a box's corners, at @a place. */
function cornersOf({ min, max }: ThreeBox, place: Matrix4): Vec3[] {
  return CORNERS.map((c) => new Vector3(c & 1 ? max.x : min.x, c & 2 ? max.y : min.y, c & 4 ? max.z : min.z).applyMatrix4(place).toArray());
}

const color = (c: Rgba) => new Color().setRGB(c[0], c[1], c[2], SRGBColorSpace);

function geometryOf(m: MeshData) {
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(m.positions, 3));
  g.setAttribute("normal", new BufferAttribute(m.normals, 3));
  g.setIndex(new BufferAttribute(m.index, 1));
  return g;
}

export class Board3D {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly perspective = new PerspectiveCamera((HALF_ANGLE * 360) / Math.PI, 1, 0.1, 1000);
  private readonly orthographic = new OrthographicCamera(-1, 1, 1, -1, 0.1, 1000);
  private camera: PerspectiveCamera | OrthographicCamera = this.perspective;
  private readonly controls: OrbitControls;
  private readonly lights = new Group();

  private readonly boardGroup = new Group();
  private readonly partsGroup = new Group();
  private readonly marks = new Group();
  /** What the others who have the board open do (peers.ts). */
  private readonly others = new Group();
  /** What plugins have on the board. */
  private readonly sheets = new Group();
  private readonly gridGroup = new Group();
  /** The boxes around the models, and the blocks in place of those that are missing; made again when stale. */
  private readonly boxes = new Group();
  private readonly blocks = new Group();
  private overlaysStale = false;
  /** What Shown switches, by its name. */
  private readonly switched = new Map<string, Object3D[]>();
  private readonly models3d: ModelGroup[] = [];
  /** The models that didn't load, but may later. */
  private failed: ModelPlaces[] = [];
  /** Footprints' extruded bodies: which footprint each mesh is of. */
  private readonly bodies = new Map<Mesh, number>();
  private readonly materials: Material[] = [];

  private data: BoardScene | null = null;
  private box: Box3 = { min: [-1, -1, -1], max: [1, 1, 1] };
  /** The board's own box, without what stands on it. */
  private plate: Box3 = this.box;
  /** Counts the scenes shown: models that arrive for one before are dropped. */
  private generation = 0;
  private shown: Shown = { ...SHOWN };
  private selected = new Set<string>();
  private hovered: string | null = null;
  private accent = "#e07b39";

  private frame = 0;
  private running = false;
  private motion: { from: CameraState; to: CameraState; start: number } | null = null;
  private readonly resizer: ResizeObserver;
  private readonly raycaster = new Raycaster();
  private hoverAt: { x: number; y: number } | null = null;

  constructor(
    private readonly host: HTMLElement,
    private readonly library: Models,
    private readonly events: Board3DEvents = {},
  ) {
    // (Throws where the browser has no WebGL 2: the pane says so)
    this.renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    this.renderer.toneMapping = NeutralToneMapping;
    this.canvas = this.renderer.domElement;
    this.canvas.className = "canvas-3d";
    this.canvas.tabIndex = -1;
    host.append(this.canvas);

    const room = new RoomEnvironment();
    const maker = new PMREMGenerator(this.renderer);
    this.scene.environment = maker.fromScene(room, 0.04).texture;
    this.scene.environmentIntensity = 0.8;
    room.dispose();
    maker.dispose();
    const key = new DirectionalLight(0xffffff, 3);
    key.position.set(-0.5, 0.9, 1);
    this.lights.add(key, key.target, new AmbientLight(0xffffff, 0.5));
    this.scene.add(this.lights, this.boardGroup, this.partsGroup, this.marks, this.others, this.sheets, this.gridGroup, this.boxes, this.blocks);

    for (const c of [this.perspective, this.orthographic]) c.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.controls.dampingFactor = 0.14;
    this.controls.zoomToCursor = true;
    this.controls.rotateSpeed = 0.9;
    this.controls.minPolarAngle = POLE;
    this.controls.maxPolarAngle = Math.PI - POLE;
    this.controls.addEventListener("change", () => this.moved());
    this.controls.addEventListener("start", () => (this.motion = null));
    this.controls.addEventListener("end", () => this.events.onRest?.());

    this.place({ projection: "perspective", direction: VIEWS.home, target: [0, 0, 0], distance: 100 });
    this.resizer = new ResizeObserver(() => this.resize());
    this.resizer.observe(host);
    this.pointer();
    this.resize();
  }

  // ---- Drawing

  /** Draw while the view is on screen. */
  run(on: boolean) {
    this.running = on;
    if (on) {
      this.resize();
      this.invalidate();
    } else if (this.frame) {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
    }
  }

  invalidate() {
    if (!this.running || this.frame) return;
    this.frame = requestAnimationFrame((t) => {
      this.frame = 0;
      this.draw(t);
    });
  }

  private draw(now: number) {
    if (this.motion) this.step(now);
    // (Damping: the controls move on after the pointer let go, and say so, which asks for the next frame)
    else this.controls.update();
    if (this.hoverAt) this.hover();
    this.render();
  }

  private render() {
    if (this.overlaysStale) this.overlays();
    this.clip();
    this.lights.quaternion.copy(this.camera.quaternion);
    this.scene.environmentRotation.setFromQuaternion(this.camera.quaternion);
    this.renderer.render(this.scene, this.camera);
    this.events.onDrawn?.();
  }

  private resize() {
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    if (!w || !h) return;
    const ratio = Math.min(devicePixelRatio || 1, 2);
    const size = this.renderer.getSize(new Vector2());
    if (size.x === w && size.y === h && this.renderer.getPixelRatio() === ratio) return;
    // A board that was wholly in view stays so in a view of another shape (Split, a phone turned)
    const { motion } = this;
    const at = motion?.to ?? this.state;
    const { span } = at;
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(w, h);
    this.perspective.aspect = w / h;
    this.perspective.updateProjectionMatrix();
    this.frustum();
    if (this.data && span && span > WHOLE) {
      const distance = span * this.filling(at.direction);
      if (motion) motion.to = { ...at, distance };
      else this.place({ ...at, distance });
    }
    // (Drawn right away: a canvas resized is blank until it is)
    if (this.running) this.render();
  }

  /** The orthographic camera shows at its target what the perspective one would. */
  private frustum() {
    const half = Math.tan(HALF_ANGLE) * this.orthoHeight;
    const c = this.orthographic;
    c.top = half;
    c.bottom = -half;
    c.right = half * this.perspective.aspect;
    c.left = -c.right;
    c.updateProjectionMatrix();
  }

  /** The distance at which the perspective view would be as tall as the orthographic one at zoom 1. */
  private orthoHeight = 100;

  /** The near and far planes just round the board, so that layers micrometers apart never fight. */
  private clip() {
    const c = this.camera;
    const p = c.position;
    const reach = Math.hypot(...this.box.max.map((v, i) => v - this.box.min[i]));
    const near = distanceTo(this.box, [p.x, p.y, p.z]);
    const far = near + reach * 2 + 10;
    if (c === this.orthographic) {
      c.near = -far;
      c.far = far * 2;
    } else {
      c.near = Math.max(near * 0.95, far / 5000, 0.05);
      c.far = far * 1.05;
    }
    c.updateProjectionMatrix();
  }

  // ---- The camera

  get state(): CameraState {
    const t = this.controls.target;
    const p = this.camera.position;
    const away: Vec3 = [p.x - t.x, p.y - t.y, p.z - t.z];
    const distance = this.camera === this.orthographic ? this.orthoHeight / this.orthographic.zoom : Math.hypot(...away);
    const direction = directionOf(away);
    return { projection: this.projection, direction, target: [t.x, t.y, t.z], distance, span: distance / this.filling(direction) };
  }

  /** The distance at which the board just fills the view. */
  private filling(d: Direction) {
    return fitDistance(this.plate, d, HALF_ANGLE, this.perspective.aspect, 0);
  }

  /** The view a user left, on a canvas that may have another shape. */
  restore(s: CameraState) {
    this.place(s.span && s.span > WHOLE ? { ...s, distance: s.span * this.filling(s.direction) } : s);
  }

  get projection(): Projection {
    return this.camera === this.orthographic ? "orthographic" : "perspective";
  }

  /** The view as @a s says, at once. */
  place(s: CameraState) {
    const camera = s.projection === "orthographic" ? this.orthographic : this.perspective;
    const [x, y, z] = toCamera(s.direction);
    this.controls.target.set(...s.target);
    // (the orthographic camera's own distance shows nothing: far enough to have the board in front of it)
    camera.position.set(s.target[0] + x * s.distance, s.target[1] + y * s.distance, s.target[2] + z * s.distance);
    if (camera === this.orthographic) {
      this.orthoHeight = s.distance;
      this.orthographic.zoom = 1;
      this.frustum();
    }
    this.camera = camera;
    this.controls.object = camera;
    camera.lookAt(...s.target);
    this.controls.update();
    this.moved();
  }

  private moved() {
    this.events.onCamera?.(this.state.direction);
    this.invalidate();
  }

  /** The view as @a change says, with a short move there. */
  private go(change: Partial<CameraState>) {
    const from = this.state;
    const to = { ...from, ...change };
    to.span = to.distance / this.filling(to.direction);
    to.direction = { ...to.direction, azimuth: nearestTurn(from.direction.azimuth, to.direction.azimuth) };
    if (!this.running || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      this.place(to);
      this.events.onRest?.();
      return;
    }
    this.motion = { from, to, start: performance.now() };
    this.invalidate();
  }

  private step(now: number) {
    const m = this.motion!;
    const t = Math.min(1, Math.max(0, (now - m.start) / TURN_MS));
    const k = ease(t);
    const mix = (a: number, b: number) => a + (b - a) * k;
    this.place({
      projection: m.to.projection,
      direction: { azimuth: mix(m.from.direction.azimuth, m.to.direction.azimuth), polar: mix(m.from.direction.polar, m.to.direction.polar) },
      target: m.from.target.map((v, i) => mix(v, m.to.target[i])) as Vec3,
      // (zooming feels even when each step is the same share)
      distance: Math.exp(mix(Math.log(m.from.distance), Math.log(m.to.distance))),
    });
    if (t < 1) this.invalidate();
    else {
      this.motion = null;
      this.events.onRest?.();
    }
  }

  private middle(): Vec3 {
    return this.box.min.map((v, i) => (v + this.box.max[i]) / 2) as Vec3;
  }

  /** Look from a side, the whole board in view. */
  look(view: StandardView) {
    this.fit(VIEWS[view]);
  }

  /** The whole board in view, from @a direction (none: from where it is looked at now). */
  fit(direction: Direction = this.motion?.to.direction ?? this.state.direction) {
    this.go({ direction, target: this.middle(), distance: fitDistance(this.box, direction, HALF_ANGLE, this.perspective.aspect) });
  }

  /** The board's other side, as close as this one is. */
  flip() {
    this.go({ direction: flipped(this.motion?.to.direction ?? this.state.direction) });
  }

  setProjection(projection: Projection) {
    if (projection === this.projection) return;
    this.motion = null;
    this.place({ ...this.state, projection });
    this.events.onRest?.();
  }

  /** Turned by so many pixels of dragging. */
  turn(dx: number, dy: number) {
    this.motion = null;
    const s = this.state;
    const per = (Math.PI * 0.9) / 180;
    s.direction = { azimuth: s.direction.azimuth - dx * per, polar: Math.min(Math.PI - POLE, Math.max(POLE, s.direction.polar - dy * per)) };
    this.place(s);
  }

  /** Turned about the axis out of the board, @a angle radians (KiCad's Rotate Z). */
  spin(angle: number) {
    const { azimuth, polar } = this.motion?.to.direction ?? this.state.direction;
    this.go({ direction: { azimuth: azimuth + angle, polar } });
  }

  /** Moved by a share of the view's height, right and up on the screen; and closer by @a zoom. */
  shift(right: number, up: number, zoom = 1) {
    const s = this.motion?.to ?? this.state;
    const m = this.camera.matrixWorld.elements;
    const span = 2 * Math.tan(HALF_ANGLE) * s.distance;
    this.go({ ...s, target: s.target.map((v, i) => v + (m[i] * right + m[4 + i] * up) * span) as Vec3, distance: s.distance / zoom });
  }

  /** Closer to @a ids (the footprints selected), from the same side. */
  focus(ids: Iterable<string>) {
    const wanted = new Set(ids);
    const at = new Vector3();
    const min: Vec3 = [Infinity, Infinity, Infinity];
    const max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const f of this.data?.head.footprints ?? []) {
      if (!wanted.has(f.id)) continue;
      const m = new Matrix4().fromArray(f.matrix);
      const [x, y, w, h] = f.box;
      for (const [px, py, pz] of [[x, y, 0], [x + w, y, 0], [x, y + h, 0], [x + w, y + h, 3]]) {
        at.set(px, py, pz).applyMatrix4(m);
        for (let i = 0; i < 3; i++) {
          min[i] = Math.min(min[i], at.getComponent(i));
          max[i] = Math.max(max[i], at.getComponent(i));
        }
      }
    }
    if (min[0] === Infinity) return this.fit();
    const box = { min, max };
    const { direction } = this.state;
    this.go({ target: min.map((v, i) => (v + max[i]) / 2) as Vec3, distance: fitDistance(box, direction, HALF_ANGLE, this.perspective.aspect, 0.25) });
  }

  // ---- What is shown

  /** Show @a data in place of what was; the camera stays, but for the first. */
  setScene(data: BoardScene) {
    const first = !this.data;
    this.data = data;
    const generation = ++this.generation;
    this.empty(this.boardGroup);
    this.empty(this.partsGroup);
    for (const m of this.materials.splice(0)) m.dispose();
    this.switched.clear();
    this.bodies.clear();
    // (The models' geometry stays with the library: only their instances go)
    for (const g of this.models3d.splice(0)) for (const m of g.meshes) m.dispose();

    const { head } = data;
    const [w, h] = head.size;
    this.plate = { min: [-w / 2, -h / 2, -head.thickness / 2], max: [w / 2, h / 2, head.thickness / 2] };
    this.box = { min: [...this.plate.min], max: [...this.plate.max] };
    this.addBoard(data);
    this.addModels(data, generation);
    this.grid();
    this.apply();
    if (first) {
      const direction = VIEWS.home;
      this.place({ projection: this.projection, direction, target: this.middle(), distance: fitDistance(this.box, direction, HALF_ANGLE, this.perspective.aspect) });
    }
    this.mark();
    this.invalidate();
  }

  private empty(group: Group) {
    group.traverse((o) => {
      const mesh = o as Mesh;
      if (mesh.isMesh && !(mesh as unknown as InstancedMesh).isInstancedMesh) mesh.geometry.dispose();
      if ((mesh as unknown as InstancedMesh).isInstancedMesh && mesh.userData.own) mesh.geometry.dispose();
    });
    group.clear();
  }

  private material(c: Rgba, opts: { metalness?: number; roughness: number; see?: boolean }) {
    const m = new MeshStandardMaterial({ color: color(c), metalness: opts.metalness ?? 0, roughness: opts.roughness });
    if (opts.see && c[3] < 1) {
      m.transparent = true;
      // (KiCad mixes in screen colors, this in light, where the same share of bright copper outshines a dark mask)
      m.opacity = 1 - (1 - c[3]) ** 1.6;
    }
    this.materials.push(m);
    return m;
  }

  private switchedBy(name: keyof Shown, o: Object3D) {
    const list = this.switched.get(name);
    if (list) list.push(o);
    else this.switched.set(name, [o]);
  }

  private addBoard(data: BoardScene) {
    const { head } = data;
    const { colors } = head;
    const board = this.material(colors.board, { roughness: 0.85 });
    const copper = this.material(COPPER, { metalness: 0.55, roughness: 0.5 });
    const finish = this.material(colors.finish, { metalness: 1, roughness: 0.3 });
    const paste = this.material(colors.paste, { metalness: 0.6, roughness: 0.6 });
    const pin = this.material([0.82, 0.82, 0.78, 1], { metalness: 1, roughness: 0.32 });
    const topSide = (p: ScenePart) => p.z[0] + p.z[1] > 0;
    const index = new Map(head.footprints.map((f, i) => [f.id, i]));

    for (const part of head.parts) {
      const top = topSide(part);
      // Only what can be seen: no face of a thin layer looks at the board
      const outward: Faces = { up: top, down: !top, walls: false };
      let faces: Faces = { up: true, down: true, walls: true };
      let material: Material = board;
      switch (part.kind) {
        case "copper":
          material = copper;
          if (part.layer === "F.Cu" || part.layer === "B.Cu") faces = { ...outward, walls: true };
          break;
        case "finish":
          material = finish;
          faces = { ...outward, walls: true };
          break;
        case "mask":
          material = this.material(top ? colors.maskTop : colors.maskBottom, { roughness: 0.38, see: true });
          faces = outward;
          break;
        case "silk":
          material = this.material(top ? colors.silkTop : colors.silkBottom, { roughness: 0.7 });
          faces = outward;
          break;
        case "paste":
          material = paste;
          break;
        case "other":
          material = this.material(part.color ?? [0.7, 0.7, 0.7, 1], { roughness: 0.8, see: true });
          faces = outward;
          break;
        case "body":
          material = this.material(part.color ?? [0.2, 0.2, 0.2, 1], part.metal ? { metalness: 1, roughness: 0.35 } : { roughness: 0.6, see: true });
          break;
        case "pin":
          material = pin;
          break;
      }
      const mesh = new Mesh(geometryOf(extrude(data, part, faces)), material);
      mesh.matrixAutoUpdate = false;
      const footprint = part.footprint === undefined ? undefined : index.get(part.footprint);
      if (footprint !== undefined) {
        this.bodies.set(mesh, footprint);
        this.partsGroup.add(mesh);
        this.grow(mesh);
        continue;
      }
      if (part.kind === "board" || part.kind === "mask" || part.kind === "silk" || part.kind === "paste") this.switchedBy(part.kind, mesh);
      this.boardGroup.add(mesh);
    }

    // The holes: every kind once, as often as it is there
    const at = new Matrix4();
    for (const [rings, material, name] of [
      [data.floats(head.plating), finish, null],
      [data.floats(head.fill), board, "board"],
    ] as const) {
      for (const g of ringGroups(rings)) {
        const n = g.at.length / 2;
        const mesh = new InstancedMesh(geometryOf(g.mesh), material, n);
        mesh.userData.own = true;
        for (let i = 0; i < n; i++) mesh.setMatrixAt(i, at.makeTranslation(g.at[i * 2], g.at[i * 2 + 1], 0));
        mesh.frustumCulled = false;
        if (name) this.switchedBy(name, mesh);
        this.boardGroup.add(mesh);
      }
    }
  }

  /** The view's box takes in @a mesh too (a body that stands on the board). */
  private grow(mesh: Mesh) {
    mesh.geometry.computeBoundingBox();
    const b = mesh.geometry.boundingBox!;
    this.growTo([b.min.x, b.min.y, b.min.z], [b.max.x, b.max.y, b.max.z]);
  }

  private growTo(min: Vec3, max: Vec3) {
    for (let i = 0; i < 3; i++) {
      this.box.min[i] = Math.min(this.box.min[i], min[i]);
      this.box.max[i] = Math.max(this.box.max[i], max[i]);
    }
  }

  private addModels(data: BoardScene, generation: number) {
    const files = new Map<string, ModelPlaces>();
    for (const [i, f] of data.head.footprints.entries()) {
      for (const m of f.models) {
        const key = `${m.opacity} ${m.embedded ?? ""} ${m.file}`;
        let entry = files.get(key);
        if (!entry) files.set(key, (entry = { file: m.file, ...(m.embedded ? { embedded: { hash: m.embedded, footprint: f.id } } : {}), opacity: m.opacity, places: [], footprints: [] }));
        entry.places.push(new Matrix4().fromArray(m.matrix));
        entry.footprints.push(i);
      }
    }
    this.loadModels([...files.values()], [], generation);
  }

  /** Ask again for the models that may be there now. */
  retry() {
    const again = this.failed;
    if (again.length) this.loadModels(again, this.missing.filter((m) => !again.some((a) => a.file === m.file)), this.generation);
  }

  private missing: ModelsState["missing"] = [];

  /** @a missing: what is known not to be there. */
  private loadModels(wanted: ModelPlaces[], missing: ModelsState["missing"], generation: number) {
    this.failed = [];
    this.missing = missing;
    const state = { total: wanted.length, done: 0 };
    const say = () => this.events.onModels?.({ ...state, retry: this.failed.length > 0, missing: [...missing].sort((a, b) => a.file.localeCompare(b.file)) });
    say();
    for (const model of wanted) {
      const { file, embedded, opacity, places, footprints } = model;
      this.library
        .get(file, embedded)
        .then(
          (meshes) => {
            if (this.generation === generation) this.addModel(meshes, opacity, places, footprints);
          },
          (e: Error) => {
            if (this.generation !== generation) return;
            const parts = footprints.map((i) => this.data!.head.footprints[i]);
            const references = [...new Set(parts.map((f) => f.reference))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
            missing.push({ file, why: e.message, references, ids: [...new Set(parts.map((f) => f.id))] });
            if (e instanceof ModelProblem && e.retry) this.failed.push(model);
          },
        )
        .then(() => {
          state.done++;
          if (this.generation !== generation) return;
          say();
          if (state.done < state.total) return;
          this.overlaysStale = true;
          this.invalidate();
        })
        .catch((e: unknown) => console.error("3D view:", e));
    }
  }

  private addModel(meshes: Mesh[], opacity: number, places: Matrix4[], footprints: number[]) {
    const group: ModelGroup = { meshes: [], places, footprints, own: [], box: new ThreeBox(), drawn: [] };
    for (const m of meshes) {
      let material = m.material as MeshStandardMaterial;
      if (opacity < 1) {
        material = material.clone();
        material.transparent = true;
        material.opacity *= opacity;
        this.materials.push(material);
      }
      const mesh = new InstancedMesh(m.geometry, material, places.length);
      mesh.frustumCulled = false;
      group.meshes.push(mesh);
      group.own.push(m.matrixWorld);
      this.partsGroup.add(mesh);
      m.geometry.computeBoundingBox();
      group.box.union(m.geometry.boundingBox!.clone().applyMatrix4(m.matrixWorld));
    }
    this.models3d.push(group);
    this.fill(group);
    // Tall parts belong in the view when it is fitted
    for (const place of places) for (const p of cornersOf(group.box, place)) this.growTo(p, p);
    this.overlaysStale = true;
    if (footprints.some((i) => this.selected.has(this.data!.head.footprints[i].id))) this.mark();
    this.invalidate();
  }

  /** Is footprint @a f's model or body shown? */
  private partShown(f: SceneFootprint) {
    const s = this.shown;
    return s[f.type] && (s.dnp || !f.dnp) && (s.notInPos || !f.notInPos);
  }

  /** @a group's instances that are shown, first in its meshes. */
  private fill(group: ModelGroup) {
    const { footprints } = this.data!.head;
    group.drawn = [];
    const at = new Matrix4();
    for (const [i, place] of group.places.entries()) {
      if (!this.partShown(footprints[group.footprints[i]])) continue;
      for (const [k, mesh] of group.meshes.entries()) mesh.setMatrixAt(group.drawn.length, at.multiplyMatrices(place, group.own[k]));
      group.drawn.push(group.footprints[i]);
    }
    for (const mesh of group.meshes) {
      mesh.count = group.drawn.length;
      mesh.visible = mesh.count > 0;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.boundingSphere = null;
    }
  }

  show(change: Partial<Shown>) {
    this.shown = { ...this.shown, ...change };
    if (change.grid !== undefined) this.grid();
    this.apply();
    this.mark();
    this.invalidate();
  }

  private apply() {
    for (const [name, list] of this.switched) for (const o of list) o.visible = !!this.shown[name as keyof Shown];
    if (!this.data) return;
    const { footprints } = this.data.head;
    for (const [mesh, i] of this.bodies) mesh.visible = this.partShown(footprints[i]);
    for (const g of this.models3d) this.fill(g);
    this.overlaysStale = true;
  }

  /** The boxes around the models that are shown, and a block for each part that has nothing to show for its models. */
  private overlays() {
    this.overlaysStale = false;
    for (const group of [this.boxes, this.blocks]) {
      for (const o of group.children as Mesh[]) {
        o.geometry.dispose();
        (o.material as Material).dispose();
      }
      group.clear();
    }
    if (!this.data) return;
    const { footprints, thickness } = this.data.head;
    const lines = (boxes: Vec3[][], css: number, width: number) =>
      new LineSegments2(
        new LineSegmentsGeometry().setPositions(boxes.flatMap((corners) => EDGES.flatMap(([a, b]) => [...corners[a], ...corners[b]]))),
        new LineMaterial({ color: css, linewidth: width, toneMapped: false }),
      );

    if (this.shown.boxes) {
      const boxes = this.models3d.flatMap((g) => g.places.filter((_, i) => this.partShown(footprints[g.footprints[i]])).map((place) => cornersOf(g.box, place)));
      if (boxes.length) this.boxes.add(lines(boxes, BOXES, 1.5));
    }

    if (!this.shown.missing || !this.missing.length) return;
    const seen = new Set([...this.models3d.flatMap((g) => g.footprints), ...this.bodies.values()]);
    const without = new Set(this.missing.flatMap((m) => m.ids));
    const blocks = [...footprints.entries()]
      .filter(([i, f]) => without.has(f.id) && !seen.has(i) && this.partShown(f))
      .map(([, f]) => {
        const [x, y, w, h] = f.box;
        const m = new Matrix4().fromArray(f.matrix);
        const side = f.back ? -1 : 1;
        // (How tall it is, nobody knows: like a part of its size)
        const tall = Math.min(Math.max(Math.min(w, h) / 2, 0.4), 4);
        return CORNERS.map((c): Vec3 => {
          const at = new Vector3(c & 1 ? x + w : x, c & 2 ? y + h : y, 0).applyMatrix4(m);
          return [at.x, at.y, side * (thickness / 2 + 0.05 + (c & 4 ? tall : 0))];
        });
      });
    if (!blocks.length) return;
    const faces = new InstancedMesh(new BoxGeometry(), new MeshBasicMaterial({ color: MISSING, transparent: true, opacity: 0.22, depthWrite: false, side: DoubleSide, toneMapped: false }), blocks.length);
    const from = new Matrix4().makeTranslation(0.5, 0.5, 0.5);
    for (const [i, [o, a, b, , c]] of blocks.entries()) {
      const at = new Vector3(...o);
      const along = (p: Vec3) => new Vector3(...p).sub(at);
      faces.setMatrixAt(i, new Matrix4().makeBasis(along(a), along(b), along(c)).setPosition(at).multiply(from));
    }
    faces.frustumCulled = false;
    this.blocks.add(faces, lines(blocks, MISSING, 1.5));
  }

  private grid() {
    for (const o of this.gridGroup.children as LineSegments[]) {
      o.geometry.dispose();
      (o.material as Material).dispose();
    }
    this.gridGroup.clear();
    const step = this.shown.grid;
    if (!step || !this.data) return;
    const { origin, size, thickness } = this.data.head;
    // Lines where the board's coordinates are whole steps, a little past the board, just under it
    const margin = Math.max(10, step * 2);
    const half = [size[0] / 2 + margin, size[1] / 2 + margin];
    const points: number[] = [];
    const z = -thickness / 2 - 0.2;
    for (const axis of [0, 1]) {
      const zero = axis ? origin[1] : -origin[0];
      for (let k = Math.ceil((-half[axis] - zero) / step); k * step + zero <= half[axis]; k++) {
        const v = k * step + zero;
        if (axis) points.push(-half[0], v, z, half[0], v, z);
        else points.push(v, -half[1], z, v, half[1], z);
      }
    }
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(new Float32Array(points), 3));
    this.gridGroup.add(new LineSegments(g, new LineBasicMaterial({ color: 0x8a94a3, transparent: true, opacity: 0.45 })));
  }

  // ---- Selection

  /** The accent the page draws a selection with. */
  setAccent(css: string) {
    this.accent = css;
    this.mark();
  }

  select(ids: Iterable<string>) {
    this.selected = new Set(ids);
    this.mark();
    this.invalidate();
  }

  private setHovered(f: SceneFootprint | null) {
    if ((f?.id ?? null) === this.hovered) return;
    this.hovered = f?.id ?? null;
    this.events.onHover?.(f);
    this.mark();
    this.invalidate();
  }

  /** Tints and outlines what is selected and what the pointer is over. */
  private mark() {
    const used = new Set<Material>();
    this.marks.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      used.add(m.material as Material);
      if (m.userData.own) m.geometry.dispose();
    });
    for (const m of used) m.dispose();
    this.marks.clear();
    if (!this.data) return;
    const { footprints, thickness } = this.data.head;
    // (Bright on any part's color, whatever the theme's accent is)
    const accent = new Color(this.accent);
    const hsl = accent.getHSL({ h: 0, s: 0, l: 0 });
    accent.setHSL(hsl.h, 1, 0.6);
    const tint = (opacity: number) =>
      new MeshBasicMaterial({ color: accent, transparent: true, opacity, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4, toneMapped: false });
    for (const [ids, opacity, width] of [
      [this.selected, 0.55, 3],
      [new Set(this.hovered && !this.selected.has(this.hovered) ? [this.hovered] : []), 0.2, 1.5],
    ] as const) {
      const wanted = new Set([...footprints.keys()].filter((i) => ids.has(footprints[i].id)));
      if (!wanted.size) continue;
      const material = tint(opacity);
      for (const g of this.models3d) {
        for (const [i, footprint] of g.footprints.entries()) {
          if (!wanted.has(footprint) || !this.partShown(footprints[footprint])) continue;
          for (const [k, mesh] of g.meshes.entries()) {
            const m = new Mesh(mesh.geometry, material);
            m.matrixAutoUpdate = false;
            m.matrix.multiplyMatrices(g.places[i], g.own[k]);
            this.marks.add(m);
          }
        }
      }
      for (const [body, footprint] of this.bodies) {
        if (wanted.has(footprint) && body.visible) this.marks.add(new Mesh(body.geometry, material));
      }
      // Its outline on the board: what there is to see of a part without a model
      const lines: number[] = [];
      const p = new Vector3();
      for (const i of wanted) {
        const f = footprints[i];
        const [x, y, w, h] = f.box;
        const m = new Matrix4().fromArray(f.matrix);
        const z = (f.back ? -1 : 1) * (thickness / 2 + 0.08);
        const corners = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([cx, cy]) => {
          p.set(cx, cy, 0).applyMatrix4(m);
          return [p.x, p.y, z];
        });
        for (let c = 0; c < 4; c++) lines.push(...corners[c], ...corners[(c + 1) % 4]);
      }
      const outline = new LineSegments2(new LineSegmentsGeometry().setPositions(lines), new LineMaterial({ color: accent, linewidth: width, toneMapped: false, depthTest: false, transparent: true }));
      // (Seen through the part, which mostly covers it)
      outline.renderOrder = 1;
      outline.userData.own = true;
      this.marks.add(outline);
    }
  }

  // ---- Others

  /** What a point of the board is worked out with (null: no board yet). */
  get where() {
    return this.data?.head ?? null;
  }

  /** The others' lines, in place of those before. */
  setLines(lines: PeerLines[]) {
    this.clearLines();
    for (const { color: css, width, through, points } of lines) {
      const material = new LineMaterial({ color: new Color(css), linewidth: width, toneMapped: false, depthTest: !through, transparent: true });
      const line = new LineSegments2(new LineSegmentsGeometry().setPositions(points), material);
      line.renderOrder = 1;
      this.others.add(line);
    }
    this.invalidate();
  }

  /** What lies on the board's two sides, as large as the board is, in place of what did. */
  setSheets(sheets: { front: HTMLCanvasElement | null; back: HTMLCanvasElement | null }) {
    this.clearSheets();
    if (!this.data) return;
    const { size, thickness } = this.data.head;
    for (const [side, picture] of [[1, sheets.front], [-1, sheets.back]] as const) {
      if (!picture) continue;
      const map = new CanvasTexture(picture);
      map.colorSpace = SRGBColorSpace;
      map.anisotropy = 8;
      const material = new MeshBasicMaterial({ map, transparent: true, premultipliedAlpha: true, depthWrite: false, toneMapped: false, side: side > 0 ? FrontSide : BackSide });
      const sheet = new Mesh(new PlaneGeometry(...size), material);
      sheet.position.z = side * (thickness / 2 + SHEET_LIFT);
      this.sheets.add(sheet);
    }
    this.invalidate();
  }

  private clearSheets() {
    for (const o of this.sheets.children as Mesh<PlaneGeometry, MeshBasicMaterial>[]) {
      o.geometry.dispose();
      o.material.map?.dispose();
      o.material.dispose();
    }
    this.sheets.clear();
    this.invalidate();
  }

  private clearLines() {
    for (const o of this.others.children as LineSegments2[]) {
      o.geometry.dispose();
      o.material.dispose();
    }
    this.others.clear();
  }

  /** Is the board looked at from its back? */
  get fromBelow() {
    return this.camera.position.z < this.controls.target.z;
  }

  /** Where the view has a point, CSS pixels; null when that is outside it. */
  toScreen(p: Vec3): { x: number; y: number } | null {
    this.camera.updateMatrixWorld();
    const v = new Vector3(...p).project(this.camera);
    if (Math.abs(v.x) > 1 || Math.abs(v.y) > 1 || v.z > 1) return null;
    return { x: ((v.x + 1) / 2) * this.host.clientWidth, y: ((1 - v.y) / 2) * this.host.clientHeight };
  }

  /** The footprint at a point of the canvas (CSS pixels), or null. */
  pick(x: number, y: number): SceneFootprint | null {
    return this.at(x, y).footprint;
  }

  /** What is at a point of the canvas (CSS pixels): the footprint, and where the part or the board itself is met. */
  private at(x: number, y: number): { footprint: SceneFootprint | null; point: Vec3 | null } {
    if (!this.data) return { footprint: null, point: null };
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    this.raycaster.setFromCamera(new Vector2((x / w) * 2 - 1, 1 - (y / h) * 2), this.camera);
    const { footprints, thickness } = this.data.head;
    let best: { distance: number; footprint: number } | null = null;
    const nearer = (hits: Intersection[], footprint: (hit: Intersection) => number) => {
      for (const hit of hits) if (!best || hit.distance < best.distance) best = { distance: hit.distance, footprint: footprint(hit) };
    };
    for (const g of this.models3d) for (const mesh of g.meshes) if (mesh.visible) nearer(this.raycaster.intersectObject(mesh, false), (hit) => g.drawn[hit.instanceId!]);
    for (const [mesh, i] of this.bodies) if (mesh.visible) nearer(this.raycaster.intersectObject(mesh, false), () => i);

    // Where the ray meets the board: its nearest side
    const { origin, direction } = this.raycaster.ray;
    const along = (distance: number): Vec3 => new Vector3().copy(direction).multiplyScalar(distance).add(origin).toArray();
    if (Math.abs(direction.z) > 1e-6) {
      const back = direction.z > 0;
      const distance = ((back ? -thickness / 2 : thickness / 2) - origin.z) / direction.z;
      const at = new Vector3(...along(distance));
      const [bw, bh] = this.data.head.size;
      const onBoard = distance > 0 && Math.abs(at.x) <= bw / 2 && Math.abs(at.y) <= bh / 2;
      const hit = best as { distance: number; footprint: number } | null;
      if (hit && (!onBoard || hit.distance <= distance)) return { footprint: footprints[hit.footprint], point: along(hit.distance) };
      // The smallest footprint there, on this side (or through the board, for its pins)
      let smallest: SceneFootprint | null = null;
      let area = Infinity;
      for (const f of footprints) {
        if (f.back !== back && f.type !== "tht") continue;
        const p = at.clone().applyMatrix4(new Matrix4().fromArray(f.matrix).invert());
        const [fx, fy, fw, fh] = f.box;
        const size = fw * fh * (f.back === back ? 1 : 1e6);
        if (p.x < fx || p.x > fx + fw || p.y < fy || p.y > fy + fh || size >= area) continue;
        smallest = f;
        area = size;
      }
      return { footprint: smallest, point: onBoard ? along(distance) : null };
    }
    const hit = best as { distance: number; footprint: number } | null;
    return hit ? { footprint: footprints[hit.footprint], point: along(hit.distance) } : { footprint: null, point: null };
  }

  private hover() {
    const at = this.hoverAt!;
    this.hoverAt = null;
    const { footprint, point } = this.at(at.x, at.y);
    this.setHovered(footprint);
    this.events.onPoint?.(point);
  }

  private pointer() {
    const c = this.canvas;
    let down: { x: number; y: number; id: number } | null = null;
    const local = (e: PointerEvent | MouseEvent) => {
      const r = c.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    c.addEventListener("pointerdown", (e) => {
      down = e.button === 0 && e.isPrimary ? { x: e.clientX, y: e.clientY, id: e.pointerId } : null;
      this.hoverAt = null;
      this.setHovered(null);
    });
    c.addEventListener("pointermove", (e) => {
      if (e.buttons || e.pointerType === "touch") return;
      this.hoverAt = local(e);
      this.invalidate();
    });
    c.addEventListener("pointerleave", () => {
      this.hoverAt = null;
      this.setHovered(null);
      this.events.onPoint?.(null);
    });
    c.addEventListener("pointerup", (e) => {
      if (!down || down.id !== e.pointerId) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      down = null;
      if (moved > (e.pointerType === "touch" ? 10 : 4)) return;
      const { x, y } = local(e);
      this.events.onPick?.(this.pick(x, y), e.shiftKey || e.ctrlKey || e.metaKey);
    });
    c.addEventListener("dblclick", (e) => {
      const { x, y } = local(e);
      const f = this.pick(x, y);
      if (f) this.focus([f.id]);
      else this.fit();
    });
  }

  /** What is drawn, counted: for tests, and the settings' details. */
  stats() {
    return {
      triangles: this.renderer.info.render.triangles,
      calls: this.renderer.info.render.calls,
      parts: this.data?.head.parts.length ?? 0,
      models: this.models3d.reduce((n, g) => n + g.drawn.length, 0),
      marks: this.marks.children.length,
      others: this.others.children.length,
      boxes: this.boxes.children.length,
      blocks: (this.blocks.children[0] as InstancedMesh | undefined)?.count ?? 0,
    };
  }

  /** For tests: a footprint as the scene has it, or null. */
  footprint(id: string) {
    return this.data?.head.footprints.find((f) => f.id === id) ?? null;
  }

  /** A picture of the view as it is, at the canvas's own size: without the marks of what is selected and pointed at, the
   *  others', or the blocks for missing models. */
  async picture(): Promise<Blob> {
    this.marks.visible = this.others.visible = this.blocks.visible = false;
    this.render();
    const blob = new Promise<Blob>((done, fail) => this.canvas.toBlob((b) => (b ? done(b) : fail(new Error("the browser couldn't write the image"))), "image/png"));
    this.marks.visible = this.others.visible = this.blocks.visible = true;
    this.render();
    return blob;
  }

  /** The canvas's size in its own pixels. */
  get size() {
    return { width: this.canvas.width, height: this.canvas.height };
  }

  get footprints(): SceneFootprint[] {
    return this.data?.head.footprints ?? [];
  }

  /** The canvas's pixels now, drawn for this. */
  async image(): Promise<Blob> {
    this.render();
    return new Promise((done, fail) => this.canvas.toBlob((b) => (b ? done(b) : fail(new Error("no image"))), "image/png"));
  }

  dispose() {
    this.run(false);
    this.resizer.disconnect();
    this.controls.dispose();
    this.empty(this.boardGroup);
    this.empty(this.partsGroup);
    this.clearLines();
    this.renderer.dispose();
    // (A browser has few of them, and takes the oldest one away for the next)
    this.renderer.forceContextLoss();
    this.canvas.remove();
  }
}

import * as THREE from 'three';
import { OrbitControls } from 'https://cdn.jsdelivr.net/npm/three@0.164.1/examples/jsm/controls/OrbitControls.js';
import RAPIER from 'https://cdn.jsdelivr.net/npm/@dimforge/rapier3d-compat@0.21.0/+esm';

export const CARD_WIDTH = 0.063;
export const CARD_LENGTH = 0.088;
export const CARD_THICKNESS = 0.0012;
export const GRID_CELL = CARD_LENGTH;
export const GRID_COUNT = 8;
export const PLAYER_COLORS = ['#FFC000', '#0050B5', '#CC0000', '#4B0082', '#A0522D', '#006400'];

const GRID_SPAN = GRID_CELL * GRID_COUNT;
const CARD_HALF = { x: CARD_WIDTH / 2, y: CARD_LENGTH / 2, z: CARD_THICKNESS / 2 };

function colorNumber(hex) { return Number.parseInt(String(hex).replace('#', ''), 16); }
function radians(deg) { return deg * Math.PI / 180; }
function toRapierQuaternion(q) { return { x: q.x, y: q.y, z: q.z, w: q.w }; }

export function cardQuaternion(orientation = 'landscape', yaw = 0, tiltX = 0, tiltZ = 0) {
  const layout = orientation === 'flat'
    ? new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2)
    : new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), orientation === 'landscape' ? Math.PI / 2 : 0);
  const tip = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), radians(tiltX));
  const lean = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), radians(tiltZ));
  const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
  return turn.multiply(lean).multiply(tip).multiply(layout);
}

export function cardHalfHeight(orientation = 'landscape', yaw = 0, tiltX = 0, tiltZ = 0) {
  const rotation = cardQuaternion(orientation, yaw, tiltX, tiltZ);
  const verticalReach = (axis, halfSize) => Math.abs(new THREE.Vector3(...axis).applyQuaternion(rotation).y) * halfSize;
  return verticalReach([1, 0, 0], CARD_WIDTH / 2)
    + verticalReach([0, 1, 0], CARD_LENGTH / 2)
    + verticalReach([0, 0, 1], CARD_THICKNESS / 2);
}

function makeFrontTexture(rank, suit) {
  const canvas = document.createElement('canvas');
  canvas.width = 360; canvas.height = 504;
  const ctx = canvas.getContext('2d');
  const red = suit === '♥' || suit === '♦';
  ctx.fillStyle = '#f9f5e9'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = '#d5c8a9'; ctx.lineWidth = 7; ctx.strokeRect(9, 9, canvas.width - 18, canvas.height - 18);
  ctx.fillStyle = red ? '#b1242d' : '#182321';
  ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  ctx.font = 'bold 54px Georgia'; ctx.fillText(rank, 26, 23);
  ctx.font = 'bold 44px Georgia'; ctx.fillText(suit, 30, 77);
  ctx.save(); ctx.translate(canvas.width, canvas.height); ctx.rotate(Math.PI);
  ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.font = 'bold 54px Georgia'; ctx.fillText(rank, 26, 23);
  ctx.font = 'bold 44px Georgia'; ctx.fillText(suit, 30, 77); ctx.restore();
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.font = '150px Georgia'; ctx.fillText(suit, 180, 250);
  const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4; return texture;
}

function makeBackTexture(color) {
  const canvas = document.createElement('canvas');
  canvas.width = 360; canvas.height = 504;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = '#f1d792'; ctx.lineWidth = 8; ctx.strokeRect(14, 14, canvas.width - 28, canvas.height - 28);
  ctx.strokeStyle = '#f1d792aa'; ctx.lineWidth = 3; ctx.strokeRect(28, 28, canvas.width - 56, canvas.height - 56);
  ctx.save(); ctx.translate(180, 252); ctx.strokeStyle = '#f7e3b7b5'; ctx.lineWidth = 3;
  for (let i = 0; i < 8; i += 1) {
    ctx.rotate(Math.PI / 4); ctx.beginPath(); ctx.moveTo(-120, 0); ctx.bezierCurveTo(-45, -22, 45, 22, 120, 0); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, -120); ctx.bezierCurveTo(-22, -45, 22, 45, 0, 120); ctx.stroke();
  }
  ctx.beginPath(); ctx.arc(0, 0, 58, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.arc(0, 0, 21, 0, Math.PI * 2); ctx.stroke();
  ctx.restore();
  const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4; return texture;
}

function cardFaceFor(index) {
  const ranks = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  const suits = ['♠', '♥', '♦', '♣'];
  return { rank: ranks[index % ranks.length], suit: suits[Math.floor(index / ranks.length) % suits.length] };
}

export class HousePhysics {
  static async create(canvas, callbacks = {}) {
    await RAPIER.init();
    return new HousePhysics(canvas, callbacks);
  }

  constructor(canvas, callbacks) {
    this.canvas = canvas;
    this.callbacks = callbacks;
    this.cards = new Map();
    this.preview = null;
    this.destroyed = false;
    this.accumulator = 0;
    this.lastTime = performance.now();
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#163c2b');
    this.scene.fog = new THREE.Fog('#163c2b', 2.8, 7.5);
    this.camera = new THREE.PerspectiveCamera(43, 1, 0.01, 40);
    this.camera.position.set(0.74, 1.03, 1.55);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.minDistance = 0.38;
    this.controls.maxDistance = 3.7;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.enableRotate = false;
    this.controls.enablePan = false;
    this.controls.target.set(0, GRID_SPAN * 0.25, 0);
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.world.timestep = 1 / 60;
    this.createTable();
    this.createLights();
    this.createGrid();
    this.createGroundCollider();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas.parentElement);
    this.resize();
    this.animate = this.animate.bind(this);
    this.raf = requestAnimationFrame(this.animate);
  }

  createTable() {
    const tableSize = GRID_SPAN + 0.44;
    const felt = new THREE.Mesh(new THREE.BoxGeometry(tableSize, 0.055, tableSize), new THREE.MeshStandardMaterial({ color: '#174b35', roughness: 0.93 }));
    felt.position.y = -0.029; felt.receiveShadow = true; this.scene.add(felt);
    const edge = new THREE.Mesh(new THREE.BoxGeometry(tableSize + 0.11, 0.065, tableSize + 0.11), new THREE.MeshStandardMaterial({ color: '#51251a', roughness: 0.35, metalness: 0.08 }));
    edge.position.y = -0.073; edge.receiveShadow = true; this.scene.add(edge);
    const top = new THREE.Mesh(new THREE.BoxGeometry(tableSize + 0.035, 0.016, tableSize + 0.035), new THREE.MeshStandardMaterial({ color: '#7a3f25', roughness: 0.43 }));
    top.position.y = -0.035; top.receiveShadow = true; this.scene.add(top);
    const feltTop = new THREE.Mesh(new THREE.PlaneGeometry(tableSize, tableSize), new THREE.MeshStandardMaterial({ color: '#1b563c', roughness: 0.97 }));
    feltTop.rotation.x = -Math.PI / 2; feltTop.position.y = 0.0005; feltTop.receiveShadow = true; this.scene.add(feltTop);
  }

  createLights() {
    this.scene.add(new THREE.HemisphereLight('#f5e4c0', '#16261d', 2.1));
    const key = new THREE.DirectionalLight('#fff0cf', 2.7); key.position.set(-1.4, 2.4, 1.1); key.castShadow = true;
    key.shadow.mapSize.set(1536, 1536); key.shadow.camera.left = -1.5; key.shadow.camera.right = 1.5;
    key.shadow.camera.top = 2.5; key.shadow.camera.bottom = -0.6; key.shadow.bias = -0.0005; this.scene.add(key);
    const fill = new THREE.PointLight('#91c5a0', 0.8, 4); fill.position.set(1.3, 1.5, -1.2); this.scene.add(fill);
  }

  createGrid() {
    const half = GRID_SPAN / 2;
    const cube = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(GRID_SPAN, GRID_SPAN, GRID_SPAN)), new THREE.LineBasicMaterial({ color: '#e0c58b', transparent: true, opacity: 0.48 }));
    cube.position.y = GRID_SPAN / 2 + 0.003; cube.name = 'build-volume-edge'; this.scene.add(cube);
    const points = [];
    for (let xi = 0; xi <= GRID_COUNT; xi += 1) {
      const x = -half + xi * GRID_CELL;
      for (let yi = 0; yi <= GRID_COUNT; yi += 1) {
        const y = yi * GRID_CELL + 0.004;
        points.push(x, y, -half, x, y, half);
      }
    }
    for (let zi = 0; zi <= GRID_COUNT; zi += 1) {
      const z = -half + zi * GRID_CELL;
      for (let yi = 0; yi <= GRID_COUNT; yi += 1) {
        const y = yi * GRID_CELL + 0.004;
        points.push(-half, y, z, half, y, z);
      }
    }
    for (let xi = 0; xi <= GRID_COUNT; xi += 1) {
      const x = -half + xi * GRID_CELL;
      for (let zi = 0; zi <= GRID_COUNT; zi += 1) {
        const z = -half + zi * GRID_CELL;
        points.push(x, 0.004, z, x, GRID_SPAN + 0.004, z);
      }
    }
    const geometry = new THREE.BufferGeometry(); geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    const lattice = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: '#9ed4aa', transparent: true, opacity: 0.16 }));
    lattice.name = 'card-length-cubic-grid'; this.scene.add(lattice);
    const floorGrid = new THREE.GridHelper(GRID_SPAN, GRID_COUNT, '#e0c58b', '#a9cfad');
    floorGrid.position.y = 0.006; floorGrid.material.transparent = true; floorGrid.material.opacity = 0.26; this.scene.add(floorGrid);
    this.gridHalf = half;
  }

  createGroundCollider() {
    const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.012, 0));
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(GRID_SPAN * 0.74, 0.012, GRID_SPAN * 0.74).setFriction(0.95).setRestitution(0.01), body);
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const width = Math.max(1, rect.width); const height = Math.max(1, rect.height);
    this.camera.aspect = width / height; this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  }

  boundToTable(value) { return Math.max(-this.gridHalf + CARD_LENGTH / 2, Math.min(this.gridHalf - CARD_LENGTH / 2, value)); }

  tablePoint(event, planeY = 0) {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    const raycaster = new THREE.Raycaster(); raycaster.setFromCamera(ndc, this.camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -planeY);
    const hit = new THREE.Vector3();
    if (!raycaster.ray.intersectPlane(plane, hit)) return null;
    return { x: this.boundToTable(hit.x), z: this.boundToTable(hit.z) };
  }

  cardAt(event, boardIndex = null) {
    const candidates = Array.from(this.cards.values())
      .filter((card) => boardIndex == null || card.boardIndex === boardIndex)
      .map((card) => card.mesh);
    if (!candidates.length) return null;
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    const raycaster = new THREE.Raycaster(); raycaster.setFromCamera(ndc, this.camera);
    const hit = raycaster.intersectObjects(candidates, false)[0];
    return hit ? this.cards.get(hit.object.userData.cardId) || null : null;
  }

  moveCard(id, point) {
    const card = this.cards.get(id);
    if (!card || !point) return false;
    const current = card.body.translation();
    card.body.setTranslation({
      x: this.boundToTable(point.x),
      y: current.y,
      z: this.boundToTable(point.z),
    }, true);
    card.body.wakeUp();
    card.stable = false;
    card.stableFrames = 0;
    if (card.previousSupport) card.fellFromSupport = true;
    card.fallReported = false;
    return true;
  }

  cardPosition(id) {
    const card = this.cards.get(id);
    if (!card) return null;
    const point = card.body.translation();
    return { x: point.x, y: point.y, z: point.z };
  }

  focus(x = 0, y = GRID_SPAN * 0.25, z = 0) {
    const delta = new THREE.Vector3(x - this.controls.target.x, y - this.controls.target.y, z - this.controls.target.z);
    this.controls.target.add(delta); this.camera.position.add(delta); this.controls.update();
  }

  orbitCamera(horizontalDelta = 0, verticalDelta = 0) {
    const target = this.controls.target;
    const offset = this.camera.position.clone().sub(target);
    const spherical = new THREE.Spherical().setFromVector3(offset);
    spherical.theta -= horizontalDelta * 0.008;
    spherical.phi = THREE.MathUtils.clamp(spherical.phi + verticalDelta * 0.008, 0.12, Math.PI * 0.49);
    this.camera.position.copy(target).add(new THREE.Vector3().setFromSpherical(spherical));
    this.camera.lookAt(target);
    this.controls.update();
  }

  makeMesh(rank, suit, color, transparent = false) {
    const front = makeFrontTexture(rank, suit); const back = makeBackTexture(color);
    const edge = new THREE.MeshStandardMaterial({ color: '#eadbbd', roughness: 0.82, transparent, opacity: transparent ? 0.38 : 1 });
    const materials = [edge, edge, edge, edge,
      new THREE.MeshStandardMaterial({ map: front, roughness: 0.65, transparent, opacity: transparent ? 0.42 : 1, side: THREE.DoubleSide }),
      new THREE.MeshStandardMaterial({ map: back, roughness: 0.65, transparent, opacity: transparent ? 0.42 : 1, side: THREE.DoubleSide })];
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(CARD_WIDTH, CARD_LENGTH, CARD_THICKNESS), materials);
    mesh.castShadow = true; mesh.receiveShadow = true;
    return mesh;
  }

  addCard(spec) {
    const { id, owner, color, rank, suit, position, rotation, role = 'single', level = 0, boardIndex = 0, buildRound = 1, scored = false } = spec;
    if (this.cards.has(id)) return this.cards.get(id);
    const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(position.x, position.y, position.z)
      .setRotation(toRapierQuaternion(rotation))
      .setLinearDamping(0.045).setAngularDamping(0.04));
    const collider = RAPIER.ColliderDesc.cuboid(CARD_HALF.x, CARD_HALF.y, CARD_HALF.z)
      .setFriction(0.9).setRestitution(0.015).setMass(0.003);
    this.world.createCollider(collider, body);
    const mesh = this.makeMesh(rank, suit, color);
    mesh.userData.cardId = id;
    this.scene.add(mesh);
    const card = { id, owner, color, rank, suit, body, mesh, role, level, boardIndex, buildRound, stable: false, stableFrames: 0, stableTier: null, scored, previousSupport: false, fellFromSupport: false, fallReported: false, stablePosition: null, stableNormalY: null, face: `${rank}${suit}` };
    this.cards.set(id, card); return card;
  }

  addStartingSquare({ idBase, owner, color, faces, boardIndex = 0, buildRound = 1 }) {
    if (!Array.isArray(faces) || faces.length < 4) return [];
    const halfSide = CARD_LENGTH / 2 - CARD_THICKNESS / 2;
    const y = cardHalfHeight('landscape') + 0.001;
    const walls = [
      { x: 0, z: -halfSide, yaw: 0 },
      { x: 0, z: halfSide, yaw: 0 },
      { x: -halfSide, z: 0, yaw: Math.PI / 2 },
      { x: halfSide, z: 0, yaw: Math.PI / 2 },
    ];
    return walls.map((wall, index) => this.addCard({
      id: `${idBase}-${index + 1}`, owner, color, ...faces[index],
      position: { x: wall.x, y, z: wall.z },
      rotation: cardQuaternion('landscape', wall.yaw),
      role: 'starting-base', level: 0, boardIndex, buildRound, scored: true,
    }));
  }

  addSingle(spec) { return this.addCard(spec); }

  showPlayerPlots(plots) {
    if (this.plotGroup) { this.scene.remove(this.plotGroup); this.plotGroup = null; }
    const group = new THREE.Group();
    const radius = GRID_CELL * 1.48;
    for (const plot of plots || []) {
      const points = [
        new THREE.Vector3(plot.x - radius, 0.012, plot.z - radius),
        new THREE.Vector3(plot.x + radius, 0.012, plot.z - radius),
        new THREE.Vector3(plot.x + radius, 0.012, plot.z + radius),
        new THREE.Vector3(plot.x - radius, 0.012, plot.z + radius),
      ];
      const line = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color: plot.color, transparent: true, opacity: 0.72 }));
      group.add(line);
    }
    this.plotGroup = group; this.scene.add(group);
  }

  hasSupport(boardIndex = 0) {
    for (const card of this.cards.values()) {
      if (card.boardIndex !== boardIndex || !card.stable || !card.previousSupport) continue;
      if (card.mesh.position.y > CARD_LENGTH * 0.22) return true;
    }
    return false;
  }

  previewGroup(type, color, faces) {
    if (this.preview && this.preview.userData.type === type && this.preview.userData.color === color) return this.preview;
    if (this.preview) this.scene.remove(this.preview);
    const group = new THREE.Group(); group.userData = { type, color, physicsActive: false };
    const card = this.makeMesh(faces[0].rank, faces[0].suit, color, true); group.add(card);
    this.preview = group; this.scene.add(group); return group;
  }

  updatePreview({ type, color, faces, point, angle = 0, tiltX = 0, tiltZ = 0, orientation = 'landscape', height = 0, baseY = null }) {
    if (!point) { if (this.preview) this.preview.visible = false; return; }
    const group = this.previewGroup(type, color, faces); group.visible = true;
    for (const mesh of group.children) {
      for (let index = 0; index < mesh.material.length; index += 1) {
        mesh.material[index].transparent = true;
        mesh.material[index].opacity = index < 4 ? 0.32 : 0.4;
      }
    }
    const x = this.boundToTable(point.x); const z = this.boundToTable(point.z); const yBase = baseY == null ? Math.max(0, height) * GRID_CELL : Math.max(0, baseY);
    const mesh = group.children[0];
    const q = cardQuaternion(orientation, angle, tiltX, tiltZ);
    mesh.position.set(x, yBase + cardHalfHeight(orientation, angle, tiltX, tiltZ) + 0.001, z);
    mesh.quaternion.copy(q);
    group.userData.previewPosition = { x, z, y: yBase };
  }

  async settleFor(milliseconds = 500) {
    const start = performance.now();
    while (performance.now() - start < milliseconds) {
      this.world.step();
      await new Promise(requestAnimationFrame);
    }
  }

  animate(now) {
    if (this.destroyed) return;
    const elapsed = Math.min(0.05, Math.max(0, (now - this.lastTime) / 1000)); this.lastTime = now;
    this.accumulator = Math.min(this.accumulator + elapsed, 0.12);
    let steps = 0;
    while (this.accumulator >= 1 / 60 && steps < 5) { this.world.step(); this.accumulator -= 1 / 60; steps += 1; }
    const lostCards = [];
    for (const card of this.cards.values()) {
      const t = card.body.translation(); const r = card.body.rotation();
      card.mesh.position.set(t.x, t.y, t.z); card.mesh.quaternion.set(r.x, r.y, r.z, r.w);
      const fallLimit = this.gridHalf + CARD_LENGTH * 1.9;
      if (t.y < -CARD_LENGTH * 3 || Math.abs(t.x) > fallLimit || Math.abs(t.z) > fallLimit) {
        lostCards.push(card);
        continue;
      }
      const lv = card.body.linvel(); const av = card.body.angvel();
      const quiet = Math.hypot(lv.x, lv.y, lv.z) < 0.012 && Math.hypot(av.x, av.y, av.z) < 0.045;
      if (quiet) card.stableFrames += steps; else card.stableFrames = 0;
      const isStable = card.stableFrames >= 30;
      if (isStable && !card.stable) {
        card.stable = true;
        const faceNormal = new THREE.Vector3(0, 0, 1).applyQuaternion(card.mesh.quaternion);
        const normalY = Math.abs(faceNormal.y);
        const stableTier = Math.max(0, Math.floor((t.y + 0.004) / GRID_CELL));
        const moved = card.stablePosition && Math.hypot(t.x - card.stablePosition.x, t.y - card.stablePosition.y, t.z - card.stablePosition.z) > CARD_LENGTH * 0.6;
        const changedSupportPlane = card.stableNormalY != null && Math.abs(normalY - card.stableNormalY) > 0.5;
        if (card.fellFromSupport && card.previousSupport && (stableTier < (card.stableTier || 0) || moved || changedSupportPlane)) {
          if (!card.fallReported && typeof this.callbacks.onCardFell === 'function') this.callbacks.onCardFell(card, card.stableTier || 0, stableTier);
          card.fallReported = true;
        }
        card.stableTier = stableTier; card.level = stableTier; card.previousSupport = true; card.fellFromSupport = false;
        card.stablePosition = { x: t.x, y: t.y, z: t.z };
        card.stableNormalY = normalY;
        if (!card.scored && typeof this.callbacks.onSettled === 'function') this.callbacks.onSettled(card, card.stableTier);
      }
      if (!isStable && card.stable) {
        card.stable = false;
        if (card.previousSupport) card.fellFromSupport = true;
        card.fallReported = false;
        if (typeof this.callbacks.onDisturbed === 'function') this.callbacks.onDisturbed(card, card.stableTier || 0);
      }
    }
    for (const card of lostCards) {
      this.scene.remove(card.mesh); this.world.removeRigidBody(card.body); this.cards.delete(card.id);
      if (typeof this.callbacks.onCardLost === 'function') this.callbacks.onCardLost(card);
    }
    this.controls.update(); this.renderer.render(this.scene, this.camera);
    this.raf = requestAnimationFrame(this.animate);
  }

  snapshot() {
    return Array.from(this.cards.values()).map((card) => {
      const p = card.body.translation(); const q = card.body.rotation(); const v = card.body.linvel(); const w = card.body.angvel();
      return { id: card.id, owner: card.owner, color: card.color, rank: card.rank, suit: card.suit, role: card.role, level: card.level, boardIndex: card.boardIndex, buildRound: card.buildRound,
        position: { x: p.x, y: p.y, z: p.z }, rotation: { x: q.x, y: q.y, z: q.z, w: q.w }, linear: { x: v.x, y: v.y, z: v.z }, angular: { x: w.x, y: w.y, z: w.z }, scored: card.scored, stableTier: card.stableTier };
    });
  }

  applySnapshot(cards) {
    if (!Array.isArray(cards)) return;
    const incoming = new Set();
    for (const data of cards) {
      incoming.add(data.id);
      let card = this.cards.get(data.id);
      if (!card) card = this.addCard({ ...data, position: data.position, rotation: data.rotation });
      card.body.setTranslation(data.position, true); card.body.setRotation(data.rotation, true);
      card.body.setLinvel(data.linear || { x: 0, y: 0, z: 0 }, true); card.body.setAngvel(data.angular || { x: 0, y: 0, z: 0 }, true);
      card.boardIndex = Number(data.boardIndex) || 0; card.buildRound = Number(data.buildRound) || 1;
      card.scored = !!data.scored; card.stableTier = data.stableTier == null ? card.stableTier : data.stableTier;
      card.stable = false; card.stableFrames = 0;
    }
    for (const [id, card] of this.cards) if (!incoming.has(id)) { this.scene.remove(card.mesh); this.world.removeRigidBody(card.body); this.cards.delete(id); }
  }

  restoreBoard(boardIndex, cards) {
    if (!Array.isArray(cards)) return;
    const incoming = new Set(cards.map((card) => card.id));
    for (const [id, card] of this.cards) {
      if (card.boardIndex === boardIndex && !incoming.has(id)) {
        this.scene.remove(card.mesh); this.world.removeRigidBody(card.body); this.cards.delete(id);
      }
    }
    for (const data of cards) {
      let card = this.cards.get(data.id);
      if (!card) card = this.addCard({ ...data, position: data.position, rotation: data.rotation });
      card.body.setTranslation(data.position, true); card.body.setRotation(data.rotation, true);
      card.body.setLinvel({ x: 0, y: 0, z: 0 }, true); card.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      card.boardIndex = boardIndex; card.scored = !!data.scored;
      card.stableTier = data.stableTier == null ? null : data.stableTier;
      card.stable = false; card.stableFrames = 0; card.fellFromSupport = false; card.fallReported = false;
    }
  }

  removePreview() { if (this.preview) { this.scene.remove(this.preview); this.preview = null; } }

  dispose() {
    this.destroyed = true; cancelAnimationFrame(this.raf); this.resizeObserver.disconnect(); this.controls.dispose();
    if (this.plotGroup) this.scene.remove(this.plotGroup);
    this.renderer.dispose(); this.world.free();
  }
}

export { THREE, RAPIER, cardFaceFor };

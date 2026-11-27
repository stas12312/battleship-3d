import * as T from 'three';
import { SIZE, FLEET, CARRIER_LENGTH, LETTERS, coordinate, key, createBoard, emptyBoard, shipCells, canPlace,
  placeShip, moveShip, removeLastShip, afloat, firingShip, strike, botTarget, weaponForLength } from './rules.mjs';
import { enableSound, playSound, setSoundSettings } from './sound.mjs';
import { roomRequest, subscribeRoom } from './rooms.mjs';

const volumeInput = document.getElementById('volume');
const volumeValue = document.getElementById('volume-value');
const musicVolumeInput = document.getElementById('music-volume');
const musicVolumeValue = document.getElementById('music-volume-value');
const muteInput = document.getElementById('mute');
const soundSettingsKey = 'north-raid-sound-settings';

try {
  const settings = JSON.parse(localStorage.getItem(soundSettingsKey));
  if (Number.isInteger(settings?.volume)) volumeInput.value = settings.volume;
  if (Number.isInteger(settings?.musicVolume)) musicVolumeInput.value = settings.musicVolume;
  muteInput.checked = settings?.muted === true;
} catch {
  // The sound controls still work if storage is unavailable.
}

function updateSoundSettings() {
  const volume = volumeInput.valueAsNumber;
  const musicVolume = musicVolumeInput.valueAsNumber;
  setSoundSettings(volume / 100, muteInput.checked, musicVolume / 100);
  volumeValue.textContent = `${volume}%`;
  volumeInput.setAttribute('aria-valuetext', volumeValue.textContent);
  musicVolumeValue.textContent = `${musicVolume}%`;
  musicVolumeInput.setAttribute('aria-valuetext', musicVolumeValue.textContent);
}

function saveSoundSettings() {
  updateSoundSettings();
  try {
    localStorage.setItem(soundSettingsKey, JSON.stringify({
      volume: volumeInput.valueAsNumber,
      musicVolume: musicVolumeInput.valueAsNumber,
      muted: muteInput.checked
    }));
  } catch {
    // Keep the settings for the current session.
  }
}

updateSoundSettings();
volumeInput.addEventListener('input', saveSoundSettings);
musicVolumeInput.addEventListener('input', saveSoundSettings);
muteInput.addEventListener('change', saveSoundSettings);
document.addEventListener('click', enableSound);
document.addEventListener('keydown', enableSound);

const ui = Object.fromEntries(['sea', 'own', 'enemy', 'status', 'turn-status', 'column', 'row', 'fire', 'restart',
  'coordinate-label', 'placement', 'rotate', 'place', 'cancel-move', 'undo', 'random', 'begin', 'help', 'reset-camera',
  'create-room', 'join-room', 'room-input', 'leave-room', 'room-status', 'enemy-label',
  'copy-code', 'copy-link', 'copy-status', 'battle-result', 'result-title', 'result-description', 'show-fleet',
  'result-restart', 'fleet-review-actions', 'fleet-restart',
  'effect-test', 'quick-win', 'quick-loss']
  .map(id => [id, document.getElementById(id)]));

function showHelp(title, actions) {
  const heading = document.createElement('h3');
  heading.textContent = title;
  const list = document.createElement('ul');
  for (const [action, description] of actions) {
    const item = document.createElement('li');
    const label = document.createElement('strong');
    label.textContent = action;
    item.append(label, ` — ${description}`);
    list.append(item);
  }
  ui.help.replaceChildren(heading, list);
}

function showBattleHelp(solo) {
  const actions = [
    ['Выбрать корабль', 'кликните по своему кораблю на поле или выберите его в списке.'],
    ['Прицелиться', 'кликните по клетке противника, задайте координаты или используйте стрелки на поле.'],
    ['Выстрелить', 'кликните по выбранной клетке ещё раз, нажмите «Огонь», Enter или пробел на поле.'],
    ['Вернуться к общему виду', 'нажмите Esc.'],
  ];
  if (solo) actions.push(
    ['Авианосец', 'сбрасывает бомбу с самолёта.'],
    ['Попадание', 'даёт ещё один выстрел. Вокруг потопленного корабля открываются соседние клетки.'],
  );
  showHelp('Бой', actions);
}

const fleetGroups = ['own', 'enemy'].map(side => {
  const panel = document.getElementById(`${side}-ships`);
  return [...new Set(FLEET)].map(length => {
    const group = document.createElement('div');
    group.className = 'fleet-ship-group';
    group.setAttribute('role', 'img');
    const ships = FLEET.filter(decks => decks === length).map(() => {
      const icon = document.createElement('img');
      icon.className = 'fleet-ship';
      icon.alt = '';
      group.append(icon);
      return icon;
    });
    panel.append(group);
    return { length, group, ships };
  });
});

function updateFleet(groups, remaining, subtract = false) {
  for (const { length, group, ships } of groups) {
    const count = remaining.filter(ship => ship.cells.length === length).length;
    const visible = subtract ? ships.length - count : count;
    const label = `${length}-палубные корабли: ${visible} из ${ships.length}`;
    group.title = label;
    group.setAttribute('aria-label', label);
    ships.forEach((icon, index) => icon.toggleAttribute('data-unavailable', index >= visible));
  }
}

const renderer = new T.WebGLRenderer({ canvas: ui.sea, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setClearColor(0x0a202b);
const scene = new T.Scene();
const overview = new T.OrthographicCamera();
const bridge = new T.PerspectiveCamera(50, 1, .1, 110);
const overviewPan = new T.Vector2();
const bridgePan = new T.Vector2();
const bridgeLook = new T.Vector2();
const bridgeRotation = new T.Euler(0, 0, 0, 'YXZ');
const panOffset = new T.Vector3();
let bridgePanDepth;
let bridgeBasePitch;
let panDrag;
let suppressDragClick = false;
let camera = overview;
let selectedShip;
const shipView = document.querySelector('#ship-view');
shipView.addEventListener('change', () => chooseShip(player.board.ships[shipView.value]));
ui['reset-camera'].addEventListener('click', () => {
  overviewPan.set(0, 0);
  bridgePan.set(0, 0);
  bridgeLook.set(0, 0);
  overview.zoom = 1;
  bridge.zoom = 1;
  updateView();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && movingShip && !readyPending) {
    event.preventDefault();
    cancelShipMove();
    ui.sea.focus();
  }
  if (event.key === 'Escape' && selectedShip) {
    event.preventDefault();
    chooseShip(undefined);
    ui.sea.focus();
  }
});
function chooseShip(ship) {
  targetClicked = false;
  if (ship !== selectedShip) {
    bridgePan.set(0, 0);
    bridgeLook.set(0, 0);
  }
  selectedShip = ship;
  shipView.value = ship ? String(player.board.ships.indexOf(ship)) : '';
  hoverCell = undefined;
  resize();
  refresh();
}
const GRID_HEIGHT = .08;
scene.add(new T.HemisphereLight(0xd7fbff, 0x526476, 2.1));
const sun = new T.DirectionalLight(0xffe3c5, 2.15);
sun.position.set(-8, 20, 5);
scene.add(sun);

const clockUniform = { value: 0 };
const shoreUniform = { value: -7.8 };
const sceneryExtent = 160;
const waves = [
  { x: .65, z: .94, speed: .95, height: .095 },
  { x: 1.65, z: -.92, speed: 1.7, height: .035 }
];
const water = new T.Mesh(new T.PlaneGeometry(2 * sceneryExtent, 2 * sceneryExtent, 400, 400), new T.ShaderMaterial({
  uniforms: {
    time: clockUniform,
    shoreZ: shoreUniform,
    waves: { value: waves.map(({ x, z, speed, height }) => new T.Vector4(x, z, speed, height)) }
  },
  vertexShader: `
    varying vec2 p;
    varying float shore;
    varying vec3 waterNormal;
    varying vec3 waterPosition;
    uniform float time;
    uniform float shoreZ;
    uniform vec4 waves[${waves.length}];
    void main() {
      p = position.xy;
      vec2 worldXZ = vec2(p.x, -p.y);
      shore = worldXZ.y - shoreZ - .52 * sin(p.x * .39) - .28 * cos(p.x * .81);
      float fade = smoothstep(0., 2.4, shore);
      float height = 0.;
      vec2 slope = vec2(0.);
      for (int i = 0; i < ${waves.length}; i++) {
        vec4 wave = waves[i];
        float phase = dot(worldXZ, wave.xy) - time * wave.z;
        height += sin(phase) * wave.w;
        slope += cos(phase) * wave.w * wave.xy;
      }
      waterNormal = vec3(-slope.x * fade, 1., -slope.y * fade);
      vec4 displaced = modelMatrix * vec4(p, height * fade, 1.);
      waterPosition = displaced.xyz;
      gl_Position = projectionMatrix * viewMatrix * displaced;
    }`,
  fragmentShader: `
    varying vec2 p;
    varying float shore;
    varying vec3 waterNormal;
    varying vec3 waterPosition;
    uniform float time;
    void main() {
      float shallow = 1. - smoothstep(0., 3.5, shore);
      float drift = time * .52;
      float bend = sin(p.x * .86 + drift * .4) + .42 * sin(p.x * 1.73 - drift * .3);
      float ribbon = sin(p.y * 3.3 + p.x * .4 + bend - drift);
      float gaps = smoothstep(.18, .84, sin(p.x * 1.32 + p.y * .83 + drift * .6));
      vec3 color = mix(vec3(.035,.19,.27), vec3(.09,.49,.49), shallow);
      vec3 normal = normalize(waterNormal);
      vec3 light = normalize(vec3(-.55, .8, -.35));
      vec3 view = isOrthographic
        ? vec3(viewMatrix[0].z, viewMatrix[1].z, viewMatrix[2].z)
        : normalize(cameraPosition - waterPosition);
      float diffuse = dot(normal, light) - light.y;
      float reflection = pow(max(0., dot(normal, normalize(light + view))), 48.);
      color += vec3(.17,.33,.36) * diffuse + vec3(.12,.19,.18) * reflection;
      color += vec3(.008,.028,.035) * ribbon;
      float ripple = smoothstep(.90,.99,ribbon) * gaps;
      color = mix(color, vec3(.49,.83,.82), ripple * .34);
      float wash = cos(shore * 8. + drift * 2. + .22 * bend);
      float foam = smoothstep(.74,.97,wash) * (1. - smoothstep(.05,1.25,shore));
      color = mix(color, vec3(.78,.93,.85), foam * .76);
      gl_FragColor = vec4(color, 1.);
    }`
}));
water.rotation.x = -Math.PI / 2;
water.position.y = -.15;
scene.add(water);

const flat = (color, opacity = 1) => new T.MeshBasicMaterial({
  color, opacity, transparent: opacity < 1, depthWrite: opacity === 1, side: T.DoubleSide
});
const metal = color => new T.MeshStandardMaterial({ color, roughness: .64, metalness: .25 });
const materials = {
  border: flat(0x2f7380), own: flat(0x2a8996, .18), enemy: flat(0x487581, .23),
  grid: new T.LineBasicMaterial({ color: 0x75c3c8, transparent: true, opacity: .51 }),
  hull: metal(0x35566b), deck: metal(0x92aeb8), dark: metal(0x243a49),
  trim: metal(0xc3d0cc), hostile: metal(0x765b58), hit: flat(0xff8d54),
  miss: flat(0xc2e3e7, .99), shell: flat(0xffd785),
  smoke: flat(0xbfe8f1, .52)
};
const tileShape = new T.PlaneGeometry(.94, .94);
const sphere = new T.SphereGeometry(1, 12, 8);
const cube = new T.BoxGeometry(1, 1, 1);
function addMesh(parent, geometry, material, x, y, z) {
  const mesh = new T.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}
function box(parent, material, x, y, z, w, h, d) {
  const mesh = addMesh(parent, cube, material, x, y, z);
  mesh.scale.set(w, h, d);
  return mesh;
}
function plane(parent, geometry, material, x, y, z) {
  const mesh = addMesh(parent, geometry, material, x, y, z);
  mesh.rotation.x = -Math.PI / 2;
  return mesh;
}

const coast = new T.Group();
scene.add(coast);
const shoreline = x => .52 * Math.sin(x * .39) + .28 * Math.cos(x * .81);
function coastalStrip(deep, shallow, height, color, opacity = 1) {
  const outline = new T.Shape();
  for (let x = -sceneryExtent; x <= sceneryExtent; x++) {
    const z = shoreline(x) + shallow;
    if (x === -sceneryExtent) outline.moveTo(x, -z);
    else outline.lineTo(x, -z);
  }
  for (let x = sceneryExtent; x >= -sceneryExtent; x--) outline.lineTo(x, -(shoreline(x) + deep));
  outline.closePath();
  plane(coast, new T.ShapeGeometry(outline), flat(color, opacity), 0, height, 0);
}
coastalStrip(-1.6, .30, -.115, 0x3e7172, .62);
coastalStrip(-.16, .02, -.105, 0x8caca5, .28);
coastalStrip(-.65, -.05, -.09, 0x788479);
coastalStrip(-sceneryExtent, -.55, -.08, 0x354c46);
const cliffStone = metal(0x415651);
const rockStone = metal(0x69716b);
const boulder = new T.DodecahedronGeometry(1, 0);
for (let i = Math.ceil((24 - sceneryExtent) / 1.04); i <= Math.floor((24 + sceneryExtent) / 1.04); i++) {
  const x = i * 1.04 - 24;
  const front = shoreline(x);
  const rock = addMesh(coast, boulder, rockStone, x, -.07, front - .56 - .24 * Math.cos(i * 2.3));
  rock.rotation.y = i * 1.72;
  rock.scale.set(.23 + .31 * Math.abs(Math.sin(i * 1.4)), .16 + .19 * Math.abs(Math.cos(i)), .38);
  const cliff = addMesh(coast, boulder, cliffStone, x, .09, front - 1.85);
  cliff.rotation.y = i * .93;
  cliff.scale.set(.82, .42 + .62 * Math.abs(Math.sin(i * 1.61)), .95);
}

const fogCanvas = document.createElement('canvas');
fogCanvas.width = fogCanvas.height = 128;
const ctx = fogCanvas.getContext('2d');
for (let i = 0; i < 78; i++) {
  const x = Math.random() * 128, y = Math.random() * 128, radius = 8 + Math.random() * 22;
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
  gradient.addColorStop(0, 'rgba(209,234,239,.22)');
  gradient.addColorStop(1, 'rgba(209,234,239,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}
const fogTexture = new T.CanvasTexture(fogCanvas);
fogTexture.colorSpace = T.SRGBColorSpace;
fogTexture.wrapS = fogTexture.wrapT = T.MirroredRepeatWrapping;
function makeFogMaterial(x, z) {
  const material = new T.MeshBasicMaterial({
    map: fogTexture, transparent: true, opacity: .82, depthWrite: false, color: 0xa2bcc4
  });
  const hole = { value: 0 };
  const offset = { value: new T.Vector2(x, -z) };
  material.onBeforeCompile = shader => {
    shader.uniforms.fogTime = clockUniform;
    shader.uniforms.fogHole = hole;
    shader.uniforms.fogOffset = offset;
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_pars_fragment>', `
      #include <map_pars_fragment>
      uniform float fogTime;
      uniform float fogHole;
      uniform vec2 fogOffset;
    `).replace('#include <map_fragment>', `
      vec2 fogPoint = fogOffset + vMapUv;
      float wisps = texture2D(map, fogPoint * .65 + fogTime * vec2(.032,.012)).a;
      float cloud = texture2D(map, fogPoint * .31 + fogTime * vec2(.018,-.014)).a;
      float opening = 1.0 - smoothstep(.09,.44,length(vMapUv - .5));
      diffuseColor.a *= (.25 + .75 * mix(wisps, cloud, .55)) * (1.0 - fogHole * opening);
    `);
  };
  return { material, hole };
}
const fogShape = new T.PlaneGeometry(1, 1);
const gridLabels = [];
const labelLayer = document.createElement('div');
labelLayer.className = 'grid-labels';
labelLayer.setAttribute('aria-hidden', 'true');
ui.sea.after(labelLayer);

function addGridLabel(group, text, x, z, column) {
  const element = document.createElement('span');
  element.textContent = text;
  element.className = column ? 'column-label' : 'row-label';
  labelLayer.append(element);
  gridLabels.push({ group, element, anchor: new T.Vector3(x, GRID_HEIGHT, z) });
}

const center = n => n - (SIZE - 1) / 2;
function makeField(hostile) {
  const group = new T.Group();
  const fog = [];
  scene.add(group);
  for (const edge of [-5.04, 5.04]) {
    box(group, materials.border, edge, .035, 0, .08, .08, 10.16);
    box(group, materials.border, 0, .035, edge, 10, .08, .08);
  }
  plane(group, new T.PlaneGeometry(10, 10), hostile ? materials.enemy : materials.own, 0, .01, 0);
  const vertices = [];
  for (let i = 0; i <= SIZE; i++) {
    const edge = i - SIZE / 2;
    vertices.push(edge, GRID_HEIGHT, -5, edge, GRID_HEIGHT, 5, -5, GRID_HEIGHT, edge, 5, GRID_HEIGHT, edge);
  }
  const lines = new T.BufferGeometry();
  lines.setAttribute('position', new T.Float32BufferAttribute(vertices, 3));
  const grid = new T.LineSegments(lines, materials.grid);
  grid.renderOrder = 6;
  group.add(grid);
  for (let i = 0; i < SIZE; i++) {
    addGridLabel(group, LETTERS[i], center(i), -5, true);
    addGridLabel(group, String(i + 1), -5, center(i), false);
  }
  if (hostile) {
    for (let z = 0; z < SIZE; z++) {
      for (let x = 0; x < SIZE; x++) {
        const { material, hole } = makeFogMaterial(x, z);
        const cloud = plane(group, fogShape, material, center(x), GRID_HEIGHT, center(z));
        cloud.renderOrder = 4;
        cloud.userData.hole = hole;
        fog.push(cloud);
      }
    }
  }
  const pieces = new T.Group();
  group.add(pieces);
  return { group, pieces, fog };
}

const player = makeField(false);
const rival = makeField(true);
const effects = new T.Group();
scene.add(effects);
const selectionShape = new T.PlaneGeometry(1, 1);
function makeReticleTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'rgba(255, 255, 255, 0.10)';
  ctx.fillRect(8, 8, 112, 112);
  ctx.translate(64, 64);
  ctx.beginPath();
  for (let quadrant = 0; quadrant < 4; quadrant++) {
    ctx.moveTo(34, 55);
    ctx.lineTo(55, 55);
    ctx.lineTo(55, 34);
    ctx.moveTo(26, 0);
    ctx.lineTo(40, 0);
    ctx.moveTo(21 * Math.cos(.25), 21 * Math.sin(.25));
    ctx.arc(0, 0, 21, .25, Math.PI / 2 - .25);
    ctx.rotate(Math.PI / 2);
  }
  ctx.moveTo(4, 0);
  ctx.arc(0, 0, 4, 0, Math.PI * 2);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#15232b';
  ctx.lineWidth = 8;
  ctx.stroke();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 4;
  ctx.stroke();
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  return texture;
}
const aimMaterial = new T.MeshBasicMaterial({
  map: makeReticleTexture(), transparent: true, depthTest: false, depthWrite: false
});
const aim = plane(rival.group, selectionShape, aimMaterial, 0, GRID_HEIGHT, 0);
aim.renderOrder = 10;
let hoverCell;
const botAim = new T.Group();
player.group.add(botAim);
const botAimFill = flat(0xff5439, .3);
plane(botAim, tileShape, botAimFill, 0, .10, 0);
const botAimOutline = new T.BufferGeometry().setFromPoints([
  [-.5, -.5], [.5, -.5], [.5, .5], [-.5, .5]
].map(([x, z]) => new T.Vector3(x, GRID_HEIGHT, z)));
const reticle = new T.LineLoop(botAimOutline, new T.LineBasicMaterial({ color: 0xff7053 }));
reticle.material.depthTest = false;
reticle.material.transparent = true;
reticle.renderOrder = 10;
botAim.add(reticle);
botAim.visible = false;
const placementGood = flat(0x69ecd0, .55);
const placementBad = flat(0xff705e, .58);
const placementTiles = Array.from({ length: Math.max(...FLEET) }, () =>
  plane(player.group, selectionShape, placementGood, 0, GRID_HEIGHT, 0));

const hulls = new Map();
function hullGeometry(length) {
  if (hulls.has(length)) return hulls.get(length);
  const shape = new T.Shape();
  const half = length / 2 - .09;
  const beam = .22 + length * .028;
  shape.moveTo(-half, -beam * .60);
  shape.quadraticCurveTo(-half, -beam, -half * .64, -beam);
  shape.lineTo(half * .25, -beam);
  shape.quadraticCurveTo(half * .70, -beam * .96, half, 0);
  shape.quadraticCurveTo(half * .70, beam * .96, half * .25, beam);
  shape.lineTo(-half * .64, beam);
  shape.quadraticCurveTo(-half, beam, -half, beam * .60);
  shape.closePath();
  const geometry = new T.ExtrudeGeometry(shape, {
    depth: .18, bevelEnabled: true, bevelThickness: .035, bevelSize: .018,
    bevelSegments: 2, curveSegments: 8
  });
  geometry.rotateX(-Math.PI / 2);
  const vertices = geometry.attributes.position;
  for (let i = 0; i < vertices.count; i++) {
    const y = vertices.getY(i);
    if (y < .001) vertices.setY(i, y - .27);
  }
  geometry.computeVertexNormals();
  hulls.set(length, geometry);
  return geometry;
}

const shipCylinder = new T.CylinderGeometry(1, 1, 1, 12);
const SHIP_HEIGHT = .12;
function shipDrum(parent, material, x, y, radius, height, depth = radius) {
  const part = addMesh(parent, shipCylinder, material, x, y, 0);
  part.scale.set(radius, height, depth);
  return part;
}

function buildPlane() {
  const plane = new T.Group();
  const fuselage = addMesh(plane, sphere, materials.trim, 0, .09, 0);
  fuselage.scale.set(.45, .078, .08);
  const cockpit = addMesh(plane, sphere, materials.dark, .12, .155, 0);
  cockpit.scale.set(.13, .055, .056);
  const wings = box(plane, materials.deck, .015, .083, 0, .26, .043, .99);
  wings.rotation.y = .12;
  box(plane, materials.deck, -.32, .09, 0, .13, .035, .38);
  box(plane, materials.trim, -.33, .157, 0, .13, .15, .032);
  return plane;
}

function positionShip(model, ship) {
  const first = ship.cells[0], last = ship.cells.at(-1);
  model.position.set((center(first.x) + center(last.x)) / 2, SHIP_HEIGHT, (center(first.z) + center(last.z)) / 2);
  model.rotation.set(0, ship.horizontal ? 0 : -Math.PI / 2, 0, 'YXZ');
}

function buildShip(field, ship, hostile) {
  const model = new T.Group();
  const length = ship.cells.length;
  positionShip(model, ship);
  field.pieces.add(model);
  const hull = hostile ? materials.hostile : materials.hull;
  addMesh(model, hullGeometry(length), [materials.deck, hull], 0, 0, 0);
  if (ship.weapon === 'airstrike') {
    box(model, materials.dark, 0, .24, 0, length - .35, .12, .99);
    for (const z of [-.44, .44]) box(model, materials.trim, 0, .305, z, length - .5, .012, .025);
    for (let i = -3; i <= 3; i++) {
      box(model, materials.trim, i * .47, .31, -.1, .24, .012, .035);
    }
    box(model, hull, -.52, .44, .42, .65, .28, .29);
    box(model, materials.trim, -.52, .59, .42, .54, .045, .27);
    box(model, materials.dark, -.66, .73, .42, .035, .25, .035);
    const deckPlane = buildPlane();
    deckPlane.scale.setScalar(.67);
    deckPlane.position.set(.8 - length / 2, .32, -.1);
    model.add(deckPlane);
    model.visible = !hostile;
    return { model, deckPlane, planesInFlight: 0 };
  }
  const small = length === 1;
  const bridgeX = small ? -.13 : length * .025;
  const cabin = small ? .24 : .43;
  box(model, hull, bridgeX, .285, 0, cabin, .14, cabin * .84);
  box(model, materials.dark, bridgeX, .38, 0, cabin * .91, .05, cabin * .80);
  box(model, materials.trim, bridgeX, .42, 0, cabin, .03, cabin * .89);
  const mastX = bridgeX - cabin * .25;
  const mastHeight = small ? .16 : .35;
  shipDrum(model, materials.trim, mastX, .435 + mastHeight / 2, .014, mastHeight);
  box(model, materials.dark, mastX, .42 + mastHeight, 0, .038, .035, small ? .12 : .27);
  if (!small) {
    const housing = length * .24;
    box(model, hull, bridgeX - cabin / 2 - housing / 2, .27, 0, housing, .11, .32);
    const funnels = length >= 3 ? 2 : 1;
    for (let i = 0; i < funnels; i++) {
      const x = bridgeX - cabin / 2 - housing * (i + .5) / funnels;
      shipDrum(model, materials.deck, x, .415, .095, .18, .065);
      shipDrum(model, materials.dark, x, .52, .098, .04, .068);
    }
    box(model, materials.dark, -length * .37, .235, 0, .18, .04, .19);
  }
  const turret = new T.Group();
  turret.position.set(small ? .14 : length * .29, .24, 0);
  model.add(turret);
  const muzzle = new T.Object3D();
  let barrel;
  if (ship.weapon === 'rocket') {
    turret.position.x = length * .22;
    const rows = length - 1;
    box(turret, materials.dark, 0, 0, 0, rows * .18 + .04, .056, .37);
    for (let row = 0; row < rows; row++) {
      const x = (row - (rows - 1) / 2) * .18;
      for (const z of [-.085, .085]) {
        box(turret, hull, x, .043, z, .155, .035, .145);
        box(turret, materials.trim, x - .055, .066, z, .023, .014, .09);
      }
    }
    muzzle.position.set((rows - 1) * .09, .07, .085);
    turret.add(muzzle);
  } else if (ship.weapon === 'torpedo') {
    turret.position.x = .47;
    shipDrum(turret, materials.dark, 0, .015, .125, .07);
    for (const z of [-.09, .09]) {
      const tube = shipDrum(turret, hull, 0, .10, .074, .42);
      tube.rotation.z = -Math.PI / 2;
      tube.position.z = z;
      const rim = shipDrum(turret, materials.trim, .21, .10, .077, .028);
      rim.rotation.z = tube.rotation.z;
      rim.position.z = z;
      const opening = shipDrum(turret, materials.dark, .226, .10, .058, .005);
      opening.rotation.z = tube.rotation.z;
      opening.position.z = z;
    }
    muzzle.position.set(.23, .10, .09);
    turret.add(muzzle);
  } else {
    turret.scale.setScalar(small ? .48 : .82);
    shipDrum(turret, materials.dark, 0, .02, .16, .08);
    shipDrum(turret, hull, 0, .115, .18, .13, .145);
    barrel = new T.Group();
    barrel.position.set(.29, .13, 0);
    turret.add(barrel);
    const tube = shipDrum(barrel, materials.dark, 0, 0, .032, .40);
    tube.rotation.z = -Math.PI / 2;
    muzzle.position.x = .20;
    barrel.add(muzzle);
  }
  model.visible = !hostile;
  return { model, turret, barrel, muzzle };
}

function renderFleetPreviews() {
  const preview = new T.WebGLRenderer({ alpha: true, antialias: true });
  preview.setPixelRatio(2);
  const scene = new T.Scene();
  const pieces = new T.Group();
  scene.add(pieces, new T.HemisphereLight(0xe4f8ff, 0x637985, 2.3));
  const light = new T.DirectionalLight(0xffedda, 2);
  light.position.set(3, 5, 4);
  scene.add(light);
  const camera = new T.OrthographicCamera();
  camera.position.set(0, 2.2, 8);
  camera.lookAt(0, .35, 0);

  fleetGroups.forEach((groups, side) => {
    for (const { length, ships } of groups) {
      const cells = shipCells({ x: 0, z: 0 }, length, true);
      const ship = { cells, horizontal: true, weapon: weaponForLength(length) };
      const { model } = buildShip({ pieces }, ship, side === 1);
      model.position.set(0, 0, 0);
      model.visible = true;
      const width = length * 18 + 6;
      const height = 24;
      camera.left = -width / 36;
      camera.right = width / 36;
      camera.top = height / 36;
      camera.bottom = -height / 36;
      camera.updateProjectionMatrix();
      preview.setSize(width, height, false);
      preview.render(scene, camera);
      const src = preview.domElement.toDataURL();
      for (const icon of ships) {
        icon.width = width;
        icon.height = height;
        icon.src = src;
      }
      pieces.remove(model);
    }
  });
  preview.dispose();
  preview.forceContextLoss();
}

function rockShips(field, seconds) {
  for (const [ship, { model }] of field.models) {
    if (!model.visible || ship.hits >= ship.cells.length) continue;
    const x = field.group.position.x + model.position.x;
    const z = field.group.position.z + model.position.z;
    let height = 0, slopeX = 0, slopeZ = 0;
    for (const wave of waves) {
      const phase = x * wave.x + z * wave.z - seconds * wave.speed;
      const slope = Math.cos(phase) * wave.height;
      height += Math.sin(phase) * wave.height;
      slopeX += slope * wave.x;
      slopeZ += slope * wave.z;
    }
    model.position.y = SHIP_HEIGHT + height;
    model.rotation.x = ship.horizontal ? -slopeZ : slopeX;
    model.rotation.z = ship.horizontal ? slopeX : slopeZ;
  }
}

const dot = new T.RingGeometry(.075, .115, 20);
const hitDot = new T.CircleGeometry(.15, 24);
const hitDotMaterial = new T.MeshBasicMaterial({
  color: 0xff2929, transparent: true, depthTest: false, depthWrite: false
});
const hitTile = flat(0xa13f27, .52);
const flameColors = [flat(0xff632c), flat(0xffa637), flat(0xffe094)];
const smokeCanvas = document.createElement('canvas');
smokeCanvas.width = smokeCanvas.height = 64;
const smokeContext = smokeCanvas.getContext('2d');
for (const [x, y, radius] of [[27, 32, 22], [40, 35, 19], [33, 23, 19], [33, 43, 15]]) {
  const puff = smokeContext.createRadialGradient(x, y, 0, x, y, radius);
  puff.addColorStop(0, 'rgba(255,255,255,.8)');
  puff.addColorStop(.45, 'rgba(255,255,255,.45)');
  puff.addColorStop(1, 'rgba(255,255,255,0)');
  smokeContext.fillStyle = puff;
  smokeContext.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}
const smokeTexture = new T.CanvasTexture(smokeCanvas);
const smokePuffCount = 6;
const smokeLifetime = 2.8;
const fires = [];
const animations = [];
const fireworkColors = [0xffdc72, 0xff719d, 0x77f8e4, 0xb49aff].map(color =>
  new T.MeshBasicMaterial({ color, toneMapped: false }));
let generation = 0, locked = true, ended = false, selection = { x: 0, z: 0 };
let pendingHits = [];
let placing = true, horizontal = true, placementHover;
let movingShip, moveHorizontal;
let botTurn = false;
const TEST_ROOM_CODE = 'TEST';
let testRoom = false;
let room, roomConnecting = false, readyPending = false;
let roomSocket, roomState, reconnectTimer, sentRoomAim;
let reconnectDelay = 1000;
let roomCursor = 0, roomReceived = 0, roomAnimating = false, shotPending = false, roomConnected = false;
const roomMoves = [];
const tell = message => { ui.status.textContent = message; };

function finishBattle(won, opponentFleet) {
  ended = locked = true;
  if (opponentFleet) {
    const knownShips = new Set(rival.board.ships.map(({ cells: [{ x, z }] }) => key(x, z)));
    for (const ship of opponentFleet) {
      const { x, z } = ship.cells[0];
      if (!knownShips.has(key(x, z))) {
        rival.board.ships.push(ship);
        rival.models.set(ship, buildShip(rival, ship, true));
      }
    }
  }
  const title = won ? 'Победа!' : 'Поражение';
  const description = won ? (room ? 'Флот соперника потоплен.' : 'Флот бота потоплен.') : 'Ваш флот потоплен.';
  ui['result-title'].textContent = title;
  ui['result-description'].textContent = description;
  ui['result-title'].parentElement.dataset.won = String(won);
  ui['fleet-review-actions'].hidden = true;
  ui['battle-result'].hidden = false;
  celebrateFleet(won ? player : rival);
  tell(`${title} ${description}`);
  refresh();
  ui['show-fleet'].focus({ preventScroll: true });
}

ui['show-fleet'].addEventListener('click', () => {
  if (!ended) return;
  for (const cloud of rival.fog) cloud.visible = false;
  for (const ship of afloat(rival.board)) rival.models.get(ship).model.visible = true;
  chooseShip(undefined);
  ui['battle-result'].hidden = true;
  showHelp('После боя', [
    ['Поле противника', 'показывает все его корабли и результаты выстрелов.'],
  ]);
  ui['fleet-review-actions'].hidden = false;
  const restart = ui['fleet-restart'];
  (restart.hidden || restart.disabled ? ui.sea : restart).focus({ preventScroll: true });
});

function placementLength() {
  return movingShip?.cells.length ?? (FLEET[player.board.ships.length] || 0);
}

function proposal(cell = selection) {
  return shipCells(cell, placementLength(), movingShip ? moveHorizontal : horizontal);
}

function movableShipAt(cell) {
  if (placing && !readyPending && !movingShip && cell) {
    return player.board.occupied.get(key(cell.x, cell.z));
  }
}

function drawPlacement() {
  ui.sea.classList.toggle('can-move-ship', Boolean(movableShipAt(placementHover)));
  const cells = placing ? proposal(placementHover || selection) : [];
  const material = canPlace(player.board, cells, movingShip) ? placementGood : placementBad;
  placementTiles.forEach((tile, i) => {
    const cell = cells[i];
    tile.visible = Boolean(cell && cell.x < SIZE && cell.z < SIZE);
    if (tile.visible) {
      tile.position.set(center(cell.x), GRID_HEIGHT, center(cell.z));
      tile.renderOrder = 5;
      tile.material = material;
    }
  });
}

function placementStatus() {
  if (movingShip) {
    tell(`Корабль ${coordinate(movingShip.cells[0])} выбран. Укажите новую начальную клетку.`);
    return;
  }
  const length = FLEET[player.board.ships.length];
  const ship = length === CARRIER_LENGTH ? 'авианосец' : 'корабль';
  tell(length ? `Поставьте ${ship} на ${length} кл.` : 'Флот готов. Можно начинать бой.');
}

let targetClicked = false;
function select(x, z) {
  targetClicked = false;
  hoverCell = undefined;
  selection = { x, z };
  ui.column.value = x;
  ui.row.value = z;
  refresh();
}
function refresh() {
  let turnLabel = '';
  let turnOwner = '';
  if (!placing && !ended) {
    if (room) {
      if (roomState?.started && roomState.winner === null) {
        if (roomConnected) {
          const ourTurn = roomState.turn === room.you;
          turnLabel = ourTurn ? 'Ваш ход' : 'Ход соперника';
          turnOwner = ourTurn ? 'player' : 'opponent';
        } else {
          turnLabel = 'Восстанавливаем связь…';
        }
      }
    } else {
      turnLabel = botTurn ? 'Ход противника' : 'Ваш ход';
      turnOwner = botTurn ? 'opponent' : 'player';
    }
  }
  const turnStatus = ui['turn-status'];
  if (turnStatus.textContent !== turnLabel) turnStatus.textContent = turnLabel;
  if (turnStatus.dataset.turn !== turnOwner) turnStatus.dataset.turn = turnOwner;
  const available = afloat(player.board);
  document.querySelector('#ship-control').hidden = placing;
  shipView.disabled = locked || ended;
  for (const option of Array.from(shipView.options).slice(1)) {
    option.disabled = !available.includes(player.board.ships[Number(option.value)]);
  }
  if (selectedShip && !available.includes(selectedShip)) {
    selectedShip = undefined;
    shipView.value = '';
    resize();
  }
  const hiddenFleet = Boolean(room && !ended);
  const enemyShips = hiddenFleet ? rival.board.ships : afloat(rival.board);
  ui.own.textContent = `${available.length} / ${FLEET.length}`;
  const enemyCount = hiddenFleet ? FLEET.length - enemyShips.length : enemyShips.length;
  ui.enemy.textContent = `${enemyCount} / ${FLEET.length}`;
  updateFleet(fleetGroups[0], available);
  updateFleet(fleetGroups[1], enemyShips, hiddenFleet);
  const valid = !rival.board.shots.has(key(selection.x, selection.z));
  if (locked || ended) {
    targetClicked = false;
    hoverCell = undefined;
  }
  const target = hoverCell ?? selection;
  aim.visible = !placing && !ended && (Boolean(hoverCell) || valid);
  if (aim.visible) {
    aim.position.set(center(target.x), GRID_HEIGHT, center(target.z));
    aimMaterial.color.setHex(hoverCell ? 0xffe1b1 : 0xffb75e);
    aimMaterial.opacity = locked ? .48 : 1;
  }
  ui.fire.disabled = locked || ended || !valid;
  ui.fire.textContent = selectedShip?.weapon === 'airstrike' ? 'Запустить самолёт' : 'Огонь';
  ui.placement.hidden = !placing;
  ui.fire.hidden = placing;
  ui['coordinate-label'].textContent = placing ? 'Клетка' : 'Цель';
  ui.rotate.textContent = (movingShip ? moveHorizontal : horizontal) ? 'Горизонтально' : 'Вертикально';
  ui.rotate.disabled = readyPending || placementLength() < 2;
  ui.place.textContent = movingShip ? 'Переставить' : 'Поставить';
  ui.place.disabled = readyPending || !placementLength();
  ui['cancel-move'].hidden = !movingShip;
  ui['cancel-move'].disabled = readyPending;
  ui.undo.disabled = readyPending || !player.board.ships.length;
  ui.begin.disabled = readyPending || (room && !roomConnected) || player.board.ships.length !== FLEET.length;
  drawPlacement();
  sendRoomAim();
}
function loadFleet(field, board) {
  field.board = board;
  field.pieces.clear();
  field.models = new Map(board.ships.map(ship => [ship, buildShip(field, ship, field === rival)]));
}
function start() {
  ui['battle-result'].hidden = true;
  ui['fleet-review-actions'].hidden = true;
  selectedShip = undefined;
  shipView.length = 1;
  resize();
  generation++;
  animations.length = 0;
  for (const { smoke } of fires) {
    for (const puff of smoke) puff.material.dispose();
  }
  fires.length = 0;
  effects.clear();
  for (const field of [player, rival]) {
    loadFleet(field, field === player || room ? emptyBoard() : createBoard());
    for (const cloud of field.fog) {
      cloud.visible = true;
      cloud.userData.hole.value = 0;
      cloud.material.opacity = .82;
    }
  }
  pendingHits = [];
  ended = false;
  placing = locked = horizontal = true;
  movingShip = undefined;
  botTurn = false;
  placementHover = undefined;
  botAim.visible = false;
  select(0, 0);
  showHelp('Расстановка флота', [
    ['Поставить корабль', 'кликните по начальной клетке. Корабль займёт клетки справа или снизу.'],
    ['Переставить корабль', 'кликните по нему, затем по новой начальной клетке. Esc отменяет перенос.'],
    ['Повернуть корабль', 'нажмите кнопку направления или R (К) на поле.'],
    ['Управлять с клавиатуры', 'выберите клетку стрелками и подтвердите выбор клавишей Enter или пробелом.'],
  ]);
  placementStatus();
}
function populateShipChoices() {
  player.board.ships.forEach((ship, index) => {
    const name = ship.weapon === 'airstrike' ? 'Авианосец' : `${ship.cells.length}-палубный`;
    shipView.add(new Option(`${coordinate(ship.cells[0])} · ${name}`, index));
  });
}
function enterBattle() {
  if (!placing || player.board.ships.length !== FLEET.length) return;
  populateShipChoices();
  movingShip = undefined;
  placing = locked = false;
  select(0, 0);
  showBattleHelp(true);
  tell('Ваш ход. Выберите цель.');
}

async function beginBattle() {
  if (!room) { enterBattle(); return; }
  if (!placing || !roomConnected || readyPending || player.board.ships.length !== FLEET.length) return;
  enableSound();
  const session = room;
  readyPending = true;
  refresh();
  try {
    await roomSocket.request('ready', {
      ships: player.board.ships.map(ship => ({ ...ship.cells[0], horizontal: ship.horizontal }))
    });
  } catch (error) {
    if (room === session) tell(error.message);
  } finally {
    if (room === session) { readyPending = false; refresh(); syncRoom(); }
  }
}

function cancelShipMove() {
  movingShip = placementHover = undefined;
  refresh();
  placementStatus();
}

function activatePlacementCell() {
  if (readyPending) return;
  const ship = movableShipAt(selection);
  if (ship) {
    movingShip = ship;
    moveHorizontal = ship.horizontal;
    placementHover = undefined;
    select(ship.cells[0].x, ship.cells[0].z);
    placementStatus();
    return;
  }
  placeAtSelection();
}

function placeAtSelection() {
  if (!placing || readyPending || !placementLength()) return;
  const cells = proposal();
  const ship = movingShip
    ? (moveShip(player.board, movingShip, cells, moveHorizontal) ? movingShip : undefined)
    : placeShip(player.board, cells, horizontal);
  if (!ship) {
    tell('Корабль должен целиком помещаться на поле и не касаться других.');
    return;
  }
  if (movingShip) {
    positionShip(player.models.get(ship).model, ship);
    movingShip = undefined;
  } else {
    player.models.set(ship, buildShip(player, ship, false));
  }
  refresh();
  placementStatus();
}
function animate(ms, step, finish = () => {}) {
  animations.push({ since: performance.now(), ms, step, finish });
}
function wait(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

function celebrateFleet(field) {
  const ships = afloat(field.board);
  if (!ships.length) return;
  const averageDelay = Math.max(500, 2500 / ships.length);
  const models = ships.map(ship => {
    const { model } = field.models.get(ship);
    model.visible = true;
    if (field === rival) ship.cells.forEach(clearFog);
    return model;
  });
  let launchIndex = 0;
  const launch = () => {
    const model = models[launchIndex % models.length];
    const color = fireworkColors[launchIndex % fireworkColors.length];
    launchFirework(model, color);
    launchIndex++;
    const delay = averageDelay * (.6 + Math.random() * .8);
    animate(delay, () => {}, launch);
  };
  animate(250, () => {}, launch);
}

function launchFirework(model, color) {
  const origin = effects.worldToLocal(model.localToWorld(new T.Vector3(0, .55, 0)));
  const rocket = addMesh(effects, sphere, color, origin.x, origin.y, origin.z);
  rocket.scale.set(.075, .24, .075);
  const drift = (Math.random() - .5) * 1.2;
  const height = 3 + Math.random() * 1.5;
  animate(620, t => {
    rocket.position.set(origin.x + drift * t, origin.y + height * t, origin.z);
  }, () => {
    rocket.removeFromParent();
    playSound('firework');
    const burst = new T.Group();
    burst.position.copy(rocket.position);
    effects.add(burst);
    const sparks = Array.from({ length: 24 }, () => ({
      mesh: addMesh(burst, sphere, color, 0, 0, 0),
      velocity: new T.Vector3().randomDirection().multiplyScalar(.65 + Math.random() * .9),
    }));
    animate(920, t => {
      const spread = 1 - (1 - t) ** 2;
      for (const { mesh, velocity } of sparks) {
        mesh.position.copy(velocity).multiplyScalar(spread);
        mesh.position.y -= .65 * t ** 2;
        mesh.scale.setScalar(.1 * (1 - t));
      }
    }, () => burst.removeFromParent());
  });
}

function impact(target, hit) {
  const group = new T.Group();
  group.position.copy(target);
  effects.add(group);
  const material = hit ? materials.hit : materials.smoke;
  const particles = Array.from({ length: 18 }, () => {
    const mesh = addMesh(group, sphere, material, 0, 0, 0);
    return { mesh, angle: Math.random() * 2 * Math.PI, speed: .38 + Math.random(), rise: .3 + Math.random() };
  });
  animate(680, t => {
    for (const { mesh, angle, speed, rise } of particles) {
      mesh.position.set(Math.cos(angle) * t * speed, Math.sin(Math.PI * t) * rise, Math.sin(angle) * t * speed);
      mesh.scale.setScalar((1 - t) * .13 + .02);
    }
  }, () => effects.remove(group));
}

function clearFog({ x, z }) {
  const cloud = rival.fog[key(x, z)];
  animate(380, t => { cloud.material.opacity = .82 * (1 - t); }, () => {
    cloud.visible = false;
  });
}

function markWater(field, { x, z }) {
  const marker = plane(field.pieces, dot, materials.miss, center(x), GRID_HEIGHT, center(z));
  marker.renderOrder = 7;
}

function sinkShip(field, ship) {
  const cells = new Set(ship.cells.map(({ x, z }) => key(x, z)));
  for (let i = fires.length - 1; i >= 0; i--) {
    const fire = fires[i];
    if (fire.field !== field || !cells.has(fire.cell)) continue;
    if (fire.marker) fire.marker.removeFromParent();
    field.pieces.remove(...fire.flames, ...fire.smoke);
    for (const puff of fire.smoke) puff.material.dispose();
    fires.splice(i, 1);
  }

  const { model } = field.models.get(ship);
  model.visible = true;
  const { y } = model.position;
  const { x: roll, z: pitch } = model.rotation;
  const finalRoll = roll + .64;
  const finalPitch = pitch - .24;
  model.rotation.x = finalRoll;
  model.rotation.z = finalPitch;
  model.updateWorldMatrix(true, false);
  const exposedHeight = .24;
  const depth = new T.Box3().setFromObject(model, true).max.y - exposedHeight;
  model.rotation.x = roll;
  model.rotation.z = pitch;
  animate(1700, t => {
    model.position.y = y - depth * t ** 1.5;
    model.rotation.x = T.MathUtils.lerp(roll, finalRoll, t);
    model.rotation.z = T.MathUtils.lerp(pitch, finalPitch, t);
  });
}

function mark(field, cell, result) {
  const x = center(cell.x), z = center(cell.z);
  if (field === rival) {
    if (!result.hit) clearFog(cell);
    else if (result.sunk) result.ship.cells.forEach(clearFog);
    else {
      const { hole } = field.fog[key(cell.x, cell.z)].userData;
      animate(420, t => { hole.value = t; });
    }
  }
  for (const waterCell of result.revealed) {
    if (field === rival) clearFog(waterCell);
    markWater(field, waterCell);
  }
  if (result.hit) {
    const hitMarker = plane(field.pieces, hitDot, hitDotMaterial, x, GRID_HEIGHT, z);
    hitMarker.renderOrder = 8;
  }
  if (result.hit && !result.sunk) {
    const marker = field === player ? plane(field.pieces, tileShape, hitTile, x, .14, z) : undefined;
    const flames = flameColors.map((material, i) =>
      addMesh(field.pieces, sphere, material, x + (i - 1) * .16, .41, z + (i % 2) * .12));
    const smoke = Array.from({ length: smokePuffCount }, () => {
      const puff = new T.Sprite(new T.SpriteMaterial({
        map: smokeTexture, color: 0x58616a, opacity: 0, depthWrite: false
      }));
      puff.renderOrder = 5;
      field.pieces.add(puff);
      return puff;
    });
    fires.push({ field, cell: key(cell.x, cell.z), marker, flames, smoke, x, z, since: performance.now() / 1000,
      phase: Math.random() * Math.PI * 2, base: field === player ? .68 : .43 });
  } else if (!result.hit) {
    markWater(field, cell);
  }
}

const localAim = new T.Vector3();
function aimTurret(gun, worldTarget) {
  if (!gun?.turret) return;
  gun.model.worldToLocal(localAim.copy(worldTarget));
  const dx = localAim.x - gun.turret.position.x;
  const dz = localAim.z - gun.turret.position.z;
  if (dx || dz) gun.turret.rotation.y = Math.atan2(-dz, dx);
}

function fogLaunchPoint(field) {
  let closest;
  let distance = Infinity;
  for (const [index, cloud] of field.fog.entries()) {
    if (!cloud.visible || field.board.shots.has(index)) continue;
    const { x, z } = cloud.position;
    const distanceSquared = x * x + z * z;
    if (distanceSquared >= distance) continue;
    closest = cloud;
    distance = distanceSquared;
  }
  return closest?.position.clone();
}

function flyAirstrike(field, carrier, destination, targetOnField, target, onImpact, originOnField) {
  const plane = buildPlane();
  plane.scale.setScalar(carrier ? .67 : 1);
  effects.add(plane);
  const bomb = addMesh(effects, sphere, materials.shell, 0, 0, 0);
  bomb.scale.set(.09, .15, .09);
  bomb.visible = false;
  if (carrier) {
    carrier.planesInFlight++;
    carrier.deckPlane.visible = false;
  }
  const parked = new T.Vector3(), bow = new T.Vector3(), touchdown = new T.Vector3();
  const release = new T.Vector3(), forward = new T.Vector3(), course = new T.Vector3();
  const slope = new T.Vector3(0, .35, 0), heading = new T.Vector3();
  const turn = new T.Vector3(), returnCourse = new T.Vector3();
  const outbound = new T.CubicBezierCurve3(bow, new T.Vector3(), new T.Vector3(), release);
  const turnaround = new T.CubicBezierCurve3(release, new T.Vector3(), new T.Vector3(), turn);
  const approach = new T.CubicBezierCurve3(turn, new T.Vector3(), new T.Vector3(), touchdown);
  outbound.arcLengthDivisions = turnaround.arcLengthDivisions = approach.arcLengthDivisions = 48;
  const duration = 3200, fallDuration = 480;
  let bombLanded = false;
  animate(duration, t => {
    destination.group.localToWorld(target.copy(targetOnField));
    parked.set(0, .48, 0);
    if (carrier) {
      carrier.deckPlane.getWorldPosition(parked);
      carrier.model.localToWorld(bow.set(CARRIER_LENGTH / 2 - .45, .32, -.1));
      carrier.model.localToWorld(touchdown.set(.4 - CARRIER_LENGTH / 2, .32, -.1));
    } else {
      field.group.localToWorld(parked.copy(originOnField));
      forward.copy(target).sub(parked).setY(0).normalize();
      bow.copy(parked).addScaledVector(forward, 1.4);
      touchdown.copy(parked).addScaledVector(forward, -.45);
    }
    forward.subVectors(bow, touchdown).normalize();
    release.copy(target);
    release.y += 2.6;
    course.copy(release).sub(parked).setY(0).normalize();
    outbound.v1.copy(bow).addScaledVector(forward, 4).add(slope);
    outbound.v2.copy(release).addScaledVector(course, -4);
    turn.set(-course.z, 0, course.x).multiplyScalar(5).add(release);
    returnCourse.copy(touchdown).sub(turn).setY(0).normalize();
    turnaround.v1.copy(release).addScaledVector(course, 4);
    turnaround.v2.copy(turn).addScaledVector(returnCourse, -3);
    approach.v1.copy(turn).addScaledVector(returnCourse, 6);
    approach.v2.copy(touchdown).addScaledVector(forward, -5).add(slope);
    outbound.updateArcLengths();
    turnaround.updateArcLengths();
    approach.updateArcLengths();
    const takeoffLength = parked.distanceTo(bow);
    const releaseDistance = takeoffLength + outbound.getLength();
    const approachStart = releaseDistance + turnaround.getLength();
    const touchdownDistance = approachStart + approach.getLength();
    const rolloutLength = touchdown.distanceTo(parked);
    const routeLength = touchdownDistance + rolloutLength;
    const distance = t * routeLength;
    if (distance < takeoffLength) {
      plane.position.lerpVectors(parked, bow, distance / takeoffLength);
      heading.copy(forward);
    } else if (distance < touchdownDistance) {
      const curve = distance < releaseDistance ? outbound : distance < approachStart ? turnaround : approach;
      const start = curve === outbound ? takeoffLength : curve === turnaround ? releaseDistance : approachStart;
      const progress = (distance - start) / curve.getLength();
      curve.getPointAt(progress, plane.position);
      curve.getTangentAt(progress, heading);
    } else {
      const rollout = rolloutLength ? (distance - touchdownDistance) / rolloutLength : 1;
      plane.position.lerpVectors(touchdown, parked, rollout);
      heading.copy(forward);
    }
    plane.rotation.y = Math.atan2(-heading.z, heading.x);
    if (bombLanded || distance < releaseDistance) return;
    const fall = (t - releaseDistance / routeLength) * duration / fallDuration;
    bomb.visible = fall < 1;
    bomb.position.lerpVectors(release, target, Math.min(1, fall) ** 2);
    if (fall >= 1 || t === 1) {
      bombLanded = true;
      onImpact();
    }
  }, () => {
    effects.remove(plane, bomb);
    if (carrier) {
      carrier.planesInFlight--;
      carrier.deckPlane.visible = carrier.planesInFlight === 0;
    }
  });
}

function fireFrom(field, destination, cell, finish, remoteResult, move) {
  const ship = move ? field.board.ships[move.attacker] : (field === player && selectedShip) || firingShip(field.board);
  const weapon = move?.weapon ?? ship?.weapon ?? 'cannon';
  const rocket = weapon === 'rocket', torpedo = weapon === 'torpedo';
  const airstrike = weapon === 'airstrike';
  const label = airstrike ? 'Авиаудар' : rocket ? 'Ракета' : torpedo ? 'Торпеда' : 'Пушка';
  tell(`${label} · ${field === player ? 'ваш выстрел' : 'выстрел соперника'} по ${coordinate(cell)}…`);
  playSound(weapon);
  const gun = field === player ? field.models.get(ship) : undefined;
  scene.updateMatrixWorld(true);
  const targetOnField = new T.Vector3(center(cell.x), .12, center(cell.z));
  const target = destination.group.localToWorld(targetOnField.clone());
  const land = () => {
    const result = remoteResult ? remoteResult() : strike(destination.board, cell);
    playSound(result.hit ? 'hit' : 'splash');
    impact(target, result.hit && !result.sunk);
    mark(destination, cell, result);
    if (result.sunk) sinkShip(destination, result.ship);
    finish(result);
  };
  const originOnField = field === rival ? fogLaunchPoint(field) : new T.Vector3(0, .55, 0);
  if (!originOnField) {
    land();
    return;
  }
  if (airstrike) {
    flyAirstrike(field, gun, destination, targetOnField, target, land, originOnField);
    return;
  }
  if (gun) {
    if (!rocket) aimTurret(gun, target);
    field.group.worldToLocal(gun.muzzle.getWorldPosition(originOnField));
  }
  if (torpedo) originOnField.y = targetOnField.y;
  const origin = field.group.localToWorld(originOnField.clone());
  const shell = addMesh(effects, sphere, torpedo ? materials.dark : materials.shell, origin.x, origin.y, origin.z);
  shell.scale.setScalar(.12);
  const trailMaterial = torpedo ? materials.miss : rocket ? materials.hit : materials.shell;
  const trail = Array.from({ length: 13 }, () => addMesh(effects, sphere, trailMaterial, 0, 0, 0));
  const flash = addMesh(effects, sphere, materials.hit, origin.x, origin.y, origin.z);
  const position = new T.Vector3();
  function flight(mesh, t) {
    mesh.visible = t >= 0;
    const progress = Math.max(0, t);
    position.lerpVectors(origin, target, progress);
    if (rocket) position.y += 4 * Math.sin(Math.PI * Math.sqrt(progress));
    else if (!torpedo) position.y += 13 * progress * (1 - progress);
    mesh.position.copy(position);
  }
  animate(torpedo ? 725 : rocket ? 600 : 525, t => {
    field.group.localToWorld(origin.copy(originOnField));
    destination.group.localToWorld(target.copy(targetOnField));
    if (gun && weapon === 'cannon') gun.barrel.position.x = .29 - .14 * Math.max(0, 1 - t * 7);
    flash.position.copy(origin);
    flash.visible = !torpedo && field === player && t < .13;
    flash.scale.setScalar(Math.max(.01, .38 * (1 - t * 7.6)));
    flight(shell, t);
    trail.forEach((mesh, i) => {
      flight(mesh, t - (i + 1) * .012);
      const width = (rocket ? .16 : .075) * (1 - i / trail.length);
      if (torpedo) mesh.scale.set(.09 + i * .009, .018, .09 + i * .009);
      else mesh.scale.setScalar(width);
    });
  }, () => {
    effects.remove(shell, flash, ...trail);
    land();
  });
}

function resolveShot(shooter, destination, cell, result, token) {
  const human = shooter === player;
  if (!human) botAim.visible = false;
  const summary = result.sunk ? 'Корабль потоплен' : result.hit ? 'Попадание' : 'Промах';
  if (!afloat(destination.board).length) {
    finishBattle(human);
    return;
  }
  if (!human && result.hit) {
    if (result.sunk) {
      pendingHits = pendingHits.filter(hit => !result.ship.cells.some(({ x, z }) => hit.x === x && hit.z === z));
    } else pendingHits.push(cell);
  }
  const nextHuman = human === result.hit;
  botTurn = !nextHuman;
  tell(`${coordinate(cell)} · ${summary}. ${nextHuman ? 'Ваш ход.' : 'Ход противника.'}`);
  locked = !nextHuman;
  refresh();
  if (!nextHuman) {
    wait(400).then(async () => {
      if (token !== generation) return;
      const target = botTarget(player.board, pendingHits);
      botAim.position.set(center(target.x), 0, center(target.z));
      botAim.visible = true;
      tell(`Бот целится по ${coordinate(target)}…`);
      await wait(750);
      if (token !== generation) return;
      tell(`Бот стреляет по ${coordinate(target)}…`);
      fireFrom(rival, player, target, outcome => resolveShot(rival, player, target, outcome, token));
    });
  }
}
function shoot() {
  const cell = selection;
  if (locked || ended || rival.board.shots.has(key(cell.x, cell.z))) return;
  enableSound();
  locked = true;
  refresh();
  tell(`Залп по ${coordinate(cell)}…`);
  if (room) {
    const session = room;
    shotPending = true;
    roomSocket.request('shot', selectedShip ? { ...cell, attacker: player.board.ships.indexOf(selectedShip) } : cell).catch(error => {
      if (room === session) { shotPending = false; syncRoom(); tell(error.message); }
    });
    return;
  }
  const token = generation;
  fireFrom(player, rival, cell, outcome => resolveShot(player, rival, cell, outcome, token));
}

function previewBattleResult(won) {
  if (!testRoom) return;
  enableSound();
  start();
  loadFleet(player, createBoard());
  enterBattle();
  const shooter = won ? player : rival;
  const destination = won ? rival : player;
  const finalCell = destination.board.ships.at(-1).cells.at(-1);
  for (const ship of destination.board.ships) {
    for (const cell of ship.cells) {
      if (cell === finalCell) continue;
      const result = strike(destination.board, cell);
      mark(destination, cell, result);
      if (result.sunk) sinkShip(destination, ship);
    }
  }
  showHelp('Тестовый режим', [
    ['Быстрая победа и быстрое поражение', 'запускают последний выстрел в новом одиночном бою.'],
    ['Новый бой', 'возвращает к расстановке флота.'],
  ]);
  botTurn = !won;
  locked = true;
  refresh();
  const token = generation;
  fireFrom(shooter, destination, finalCell, outcome => resolveShot(shooter, destination, finalCell, outcome, token));
}

for (let i = 0; i < SIZE; i++) {
  ui.column.add(new Option(LETTERS[i], i));
  ui.row.add(new Option(i + 1, i));
}
for (const input of [ui.column, ui.row]) {
  input.addEventListener('change', () => select(Number(ui.column.value), Number(ui.row.value)));
}
ui.fire.addEventListener('click', shoot);
const restartButtons = [ui.restart, ui['result-restart'], ui['fleet-restart']];
async function restartBattle() {
  if (!room) { start(); return; }
  if (room.you !== 0 || !ended || !roomConnected || ui.restart.disabled) return;
  const session = room;
  const round = roomState.round;
  for (const button of restartButtons) button.disabled = true;
  try {
    await roomSocket.request('restart');
  } catch (error) {
    if (room === session && roomState?.round === round) {
      roomControls(error.message);
    }
  }
}
for (const button of restartButtons) button.addEventListener('click', restartBattle);
ui['quick-win'].addEventListener('click', () => previewBattleResult(true));
ui['quick-loss'].addEventListener('click', () => previewBattleResult(false));
function rotatePlacement() {
  if (ui.rotate.disabled) return;
  if (movingShip) moveHorizontal = !moveHorizontal;
  else horizontal = !horizontal;
  refresh();
}
ui.rotate.addEventListener('click', rotatePlacement);
ui.place.addEventListener('click', placeAtSelection);
ui['cancel-move'].addEventListener('click', () => {
  cancelShipMove();
  ui.sea.focus();
});
ui.undo.addEventListener('click', () => {
  if (readyPending) return;
  const ship = removeLastShip(player.board);
  if (ship) {
    if (ship === movingShip) movingShip = undefined;
    player.pieces.remove(player.models.get(ship).model);
    player.models.delete(ship);
  }
  refresh();
  placementStatus();
});
ui.random.addEventListener('click', () => {
  if (readyPending) return;
  movingShip = placementHover = undefined;
  loadFleet(player, createBoard());
  refresh();
  placementStatus();
});
ui.begin.addEventListener('click', beginBattle);

function roomControls(message = '') {
  ui['create-room'].hidden = ui['join-room'].hidden = Boolean(room || testRoom);
  for (const button of restartButtons) {
    button.hidden = Boolean(room) && (room.you !== 0 || !ended);
    button.disabled = Boolean(room) && !roomConnected;
    button.textContent = room ? 'Начать заново' : 'Новый бой';
  }
  ui['effect-test'].hidden = !testRoom;
  ui['leave-room'].hidden = !room && !testRoom;
  ui['copy-code'].hidden = ui['copy-link'].hidden = !room;
  ui['enemy-label'].textContent = room ? 'ФЛОТ СОПЕРНИКА' : 'ФЛОТ БОТА';
  ui['room-status'].textContent = room ? `Ключ: ${room.code} · ${message}` : testRoom ? 'Ключ: test' : message;
}

function inviteLink(session) {
  const url = new URL(location.pathname, location.origin);
  if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && session.lanAddress) {
    url.hostname = session.lanAddress;
  }
  url.searchParams.set('room', session.code);
  return url.href;
}

async function copyRoomInvite(link) {
  const session = room;
  if (!session) return;
  const value = link ? inviteLink(session) : session.code;
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    if (room !== session) return;
    const previousFocus = document.activeElement;
    const field = document.createElement('textarea');
    field.value = value;
    field.readOnly = true;
    field.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.append(field);
    field.select();
    let copied = false;
    try { copied = document.execCommand('copy'); }
    catch { /* The browser may block clipboard access. */ }
    field.remove();
    previousFocus?.focus();
    if (!copied) {
      window.prompt(link ? 'Скопируйте ссылку на комнату' : 'Скопируйте код комнаты', value);
      return;
    }
  }
  if (room === session) ui['copy-status'].textContent = link ? 'Ссылка скопирована' : 'Код скопирован';
}

async function connectRoom(action, code) {
  if (room || roomConnecting || testRoom) return;
  roomConnecting = true;
  try {
    testRoom = action === 'join' && code?.trim().toUpperCase() === TEST_ROOM_CODE;
    if (!testRoom) room = await roomRequest(action, { code });
    const url = new URL(location.href);
    if (url.searchParams.has('room')) {
      url.searchParams.delete('room');
      history.replaceState(null, '', url);
    }
    start();
    roomControls(testRoom ? '' : 'Расставьте флот');
    if (testRoom) {
      ui['effect-test'].open = true;
      ui['quick-win'].focus({ preventScroll: true });
    } else {
      openRoomSocket(room);
    }
  } catch (error) {
    roomControls(error.message);
  } finally {
    roomConnecting = false;
  }
}

function exitRoom(message = '', notify = true) {
  const session = room;
  if (notify && session && !roomSocket?.send('leave')) {
    roomRequest('leave', { code: session.code }, session.token).catch(() => {});
  }
  room = undefined;
  testRoom = false;
  clearTimeout(reconnectTimer);
  roomSocket?.close();
  roomSocket = roomState = sentRoomAim = undefined;
  roomConnected = false;
  reconnectDelay = 1000;
  roomCursor = roomReceived = roomMoves.length = 0;
  ui['copy-status'].textContent = '';
  readyPending = roomAnimating = shotPending = false;
  roomControls(message);
  start();
}

function openRoomSocket(session) {
  roomSocket = subscribeRoom(session, roomReceived, roomState?.round, state => {
    if (room !== session) return;
    roomConnected = true;
    reconnectDelay = 1000;
    if (roomState && roomState.round !== state.round) {
      roomCursor = roomReceived = roomMoves.length = 0;
      readyPending = roomAnimating = shotPending = false;
      sentRoomAim = undefined;
      start();
    }
    roomState = state;
    roomMoves.push(...state.moves);
    roomReceived += state.moves.length;
    if (ended) roomControls('Бой завершён');
    syncRoom();
  }, code => {
    if (room !== session) return;
    roomConnected = false;
    sentRoomAim = undefined;
    if (code === 4004 || code === 4003) {
      exitRoom('Комната закрыта.', false);
      return;
    }
    if (!roomAnimating) botAim.visible = false;
    locked = true;
    syncRoom();
    refresh();
    roomControls('Связь прервана. Подключаемся снова…');
    reconnectTimer = setTimeout(() => openRoomSocket(session), reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 15000);
  });
}

function sendRoomAim() {
  if (!roomConnected || placing || locked || ended) return;
  const cell = hoverCell ?? selection;
  const aimCell = rival.board.shots.has(key(cell.x, cell.z)) ? null : cell;
  const next = aimCell ? key(aimCell.x, aimCell.z) : null;
  if (next !== sentRoomAim && roomSocket.send('aim', { aim: aimCell }, roomCursor)) sentRoomAim = next;
}

function renderRoomMove(move, session) {
  roomAnimating = locked = true;
  shotPending = false;
  const ours = move.from === session.you;
  const cell = { x: move.x, z: move.z };
  const [shooter, destination] = ours ? [player, rival] : [rival, player];
  botAim.visible = !ours;
  if (!ours) {
    botAim.position.set(center(cell.x), 0, center(cell.z));
  }
  tell(ours ? `Залп по ${coordinate(cell)}…` : `Соперник стреляет по ${coordinate(cell)}…`);
  refresh();
  fireFrom(shooter, destination, cell, result => {
    roomAnimating = botAim.visible = false;
    roomCursor++;
    sentRoomAim = undefined;
    tell(`${coordinate(cell)} · ${result.sunk ? 'Корабль потоплен' : result.hit ? 'Попадание' : 'Промах'}`);
    syncRoom();
  }, () => {
    if (!ours) return strike(player.board, cell);
    rival.board.shots.set(key(cell.x, cell.z), move.hit);
    for (const { x, z } of move.revealed) rival.board.shots.set(key(x, z), false);
    if (move.sunk) {
      rival.board.ships.push(move.ship);
      rival.models.set(move.ship, buildShip(rival, move.ship, true));
    }
    return move;
  }, move);
}

function syncRoom() {
  const session = room;
  const state = roomState;
  if (!session || !state || ended || roomAnimating || readyPending) return;
  if (state.ready && placing) {
    populateShipChoices();
    movingShip = undefined;
    placing = false;
  }
  if (!state.started || placing) {
    if (roomConnected) roomControls(state.joined ? 'Соперник в комнате' : 'Ждём соперника');
    if (state.ready) tell('Ждём готовности соперника.');
    refresh();
    return;
  }
  if (roomMoves.length) {
    renderRoomMove(roomMoves.shift(), session);
    return;
  }
  if (state.winner !== null) {
    botAim.visible = false;
    finishBattle(state.winner === session.you, state.opponentFleet);
    roomControls(roomConnected ? 'Бой завершён' : 'Связь прервана. Подключаемся снова…');
    return;
  }
  locked = !roomConnected || shotPending || state.turn !== session.you;
  if (roomConnected) roomControls(state.turn === session.you ? 'Ваш ход' : 'Ход соперника');
  const targetCell = roomConnected && state.opponentAim;
  botAim.visible = Boolean(targetCell);
  if (targetCell) botAim.position.set(center(targetCell.x), 0, center(targetCell.z));
  showBattleHelp(false);
  if (roomConnected && !shotPending) tell(locked ? 'Ход соперника.' : 'Ваш ход. Выберите цель.');
  refresh();
}

ui['create-room'].addEventListener('click', () => connectRoom('create'));
ui['join-room'].addEventListener('submit', event => {
  event.preventDefault();
  connectRoom('join', ui['room-input'].value.trim());
});
ui['leave-room'].addEventListener('click', () => exitRoom());
ui['copy-code'].addEventListener('click', () => copyRoomInvite(false));
ui['copy-link'].addEventListener('click', () => copyRoomInvite(true));
const raycaster = new T.Raycaster();
const pointer = new T.Vector2();
const surface = new T.Plane(new T.Vector3(0, 1, 0), -GRID_HEIGHT);
const intersection = new T.Vector3();
function waterPoint(event) {
  const rect = ui.sea.getBoundingClientRect();
  camera.updateMatrixWorld();
  pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2);
  raycaster.setFromCamera(pointer, camera);
  return raycaster.ray.intersectPlane(surface, intersection);
}
const localPoint = new T.Vector3();
function cellAt(point, field) {
  if (!point) return;
  field.group.worldToLocal(localPoint.copy(point));
  const x = Math.floor(localPoint.x + 5), z = Math.floor(localPoint.z + 5);
  if (x >= 0 && x < SIZE && z >= 0 && z < SIZE) return { x, z };
}
ui.sea.addEventListener('pointerdown', event => {
  suppressDragClick = false;
  const rotate = event.button === 2 && Boolean(selectedShip);
  if (event.pointerType !== 'mouse' || (event.button !== 0 && !rotate)) return;
  panDrag = { id: event.pointerId, x: event.clientX, y: event.clientY, active: false, rotate };
  ui.sea.setPointerCapture(event.pointerId);
});
ui.sea.addEventListener('contextmenu', event => {
  if (selectedShip && event.button === 2) event.preventDefault();
});
for (const type of ['mousedown', 'auxclick']) {
  ui.sea.addEventListener(type, event => {
    if (event.button === 1) event.preventDefault();
  });
}
ui.sea.addEventListener('wheel', event => {
  event.preventDefault();
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? ui.sea.clientHeight : 1;
  camera.zoom = T.MathUtils.clamp(camera.zoom * Math.exp(-event.deltaY * unit * .0015), .65, 2.5);
  updateView();
}, { passive: false });
ui.sea.addEventListener('lostpointercapture', event => {
  if (panDrag?.id === event.pointerId) panDrag = undefined;
});
function panCamera(dx, dy) {
  const pan = selectedShip ? bridgePan : overviewPan;
  const maxX = selectedShip ? 3 : 12;
  const maxY = selectedShip ? 2 : 6;
  const depth = selectedShip ? bridgePanDepth : 1;
  const { clientWidth: width, clientHeight: height } = ui.sea;
  if (!width || !height) return;
  const projection = camera.projectionMatrix.elements;
  pan.x = T.MathUtils.clamp(pan.x + 2 * depth * dx / (width * projection[0]), -maxX, maxX);
  pan.y = T.MathUtils.clamp(pan.y + 2 * depth * dy / (height * projection[5]), -maxY, maxY);
  updateView();
}
ui.sea.addEventListener('pointermove', event => {
  if (panDrag?.id === event.pointerId) {
    if (!(event.buttons & (panDrag.rotate ? 2 : 1))) {
      ui.sea.releasePointerCapture(event.pointerId);
      return;
    }
    const dx = event.clientX - panDrag.x;
    const dy = event.clientY - panDrag.y;
    if (!panDrag.active) {
      if (Math.hypot(dx, dy) < 5) return;
      panDrag.active = true;
      suppressDragClick = !panDrag.rotate;
      hoverCell = undefined;
      placementHover = undefined;
      refresh();
    }
    panDrag.x = event.clientX;
    panDrag.y = event.clientY;
    if (panDrag.rotate) {
      if (selectedShip) {
        bridgeLook.x = (bridgeLook.x - dx * .005) % (2 * Math.PI);
        bridgeLook.y = T.MathUtils.clamp(bridgeLook.y - dy * .005, -1.55 - bridgeBasePitch, 1.55 - bridgeBasePitch);
        updateView();
      }
    } else {
      panCamera(-dx, dy);
    }
    return;
  }
  if (event.pointerType !== 'mouse' || (locked && !placing) || ended) return;
  const point = waterPoint(event);
  if (point && selectedShip && selectedShip.weapon !== 'rocket') {
    aimTurret(player.models.get(selectedShip), point);
  }
  const cell = cellAt(point, placing ? player : rival);
  if (placing) {
    placementHover = cell;
    drawPlacement();
    return;
  }
  hoverCell = cell && !rival.board.shots.has(key(cell.x, cell.z)) ? cell : undefined;
  refresh();
});
ui.sea.addEventListener('pointerleave', () => {
  hoverCell = undefined;
  placementHover = undefined;
  refresh();
});
ui.sea.addEventListener('click', event => {
  if (event.detail && suppressDragClick) {
    suppressDragClick = false;
    return;
  }
  if ((locked && !placing) || ended) return;
  const point = waterPoint(event);
  if (!placing && !selectedShip) {
    const own = cellAt(point, player);
    const ship = own && afloat(player.board).find(s => s.cells.some(c => c.x === own.x && c.z === own.z));
    if (ship) { chooseShip(ship); return; }
  }
  const cell = cellAt(point, placing ? player : rival);
  if (!cell) return;
  if (selectedShip && targetClicked && cell.x === selection.x && cell.z === selection.z) {
    shoot();
    return;
  }
  select(cell.x, cell.z);
  if (placing) activatePlacementCell();
  else if (selectedShip) targetClicked = !rival.board.shots.has(key(cell.x, cell.z));
  else shoot();
});
const cameraKeys = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD']);
const heldCameraKeys = new Set();
window.addEventListener('keydown', event => {
  if (!cameraKeys.has(event.code) || event.ctrlKey || event.metaKey || event.altKey
      || event.target.closest?.('input, textarea, select, [contenteditable]')) return;
  event.preventDefault();
  heldCameraKeys.add(event.code);
});
window.addEventListener('keyup', event => heldCameraKeys.delete(event.code));
window.addEventListener('blur', () => heldCameraKeys.clear());
ui.sea.addEventListener('keydown', event => {
  const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    if (placing) activatePlacementCell();
    else shoot();
  } else if (placing && /^(r|к)$/i.test(event.key)) {
    event.preventDefault();
    rotatePlacement();
  } else if (Object.hasOwn(directions, event.key)) {
    event.preventDefault();
    placementHover = undefined;
    const [dx, dz] = directions[event.key];
    const clamp = n => Math.max(0, Math.min(SIZE - 1, n));
    select(clamp(selection.x + dx), clamp(selection.z + dz));
  }
});
function updateView() {
  const { clientWidth: width, clientHeight: height } = ui.sea;
  const aspect = width / height;
  const narrow = aspect < 1.17;
  ui.sea.parentElement.classList.toggle('stacked', narrow);
  player.group.position.set(narrow ? 0 : -5.95, 0, narrow ? 5.95 : 0);
  rival.group.position.set(narrow ? 0 : 5.95, 0, narrow ? -5.95 : 0);
  coast.position.z = narrow ? -13.5 : -7.8;
  shoreUniform.value = coast.position.z;
  const span = Math.max(narrow ? 18.5 : 12, (narrow ? 12.4 : 25) / aspect) / 2;
  camera = overview;
  camera.position.set(0, 26, 19);
  camera.lookAt(0, 0, 0);
  camera.left = -span * aspect;
  camera.right = span * aspect;
  camera.top = span;
  camera.bottom = -span;
  camera.near = .1;
  camera.far = 110;
  camera.updateProjectionMatrix();
  if (selectedShip) {
    camera = bridge;
    const model = player.models.get(selectedShip).model;
    const shipCenter = model.getWorldPosition(new T.Vector3());
    shipCenter.y = SHIP_HEIGHT;
    const forward = rival.group.position.clone().sub(shipCenter);
    forward.y = 0;
    forward.normalize();
    bridge.position.copy(shipCenter).addScaledVector(forward, -4.5);
    bridge.position.y += 3.5;
    const target = shipCenter.clone().lerp(rival.group.position, .42);
    bridge.lookAt(target);
    bridgePanDepth = bridge.position.distanceTo(target);
    bridge.updateMatrixWorld();
    bridge.aspect = aspect;

    const bounds = new T.Box3().setFromObject(model);
    const corners = [];
    for (const x of [bounds.min.x, bounds.max.x]) {
      for (const y of [bounds.min.y, bounds.max.y]) {
        for (const z of [bounds.min.z, bounds.max.z]) corners.push(new T.Vector3(x, y, z));
      }
    }
    for (const x of [-5.8, 5.8]) for (const z of [-5.8, 5.8]) {
      corners.push(rival.group.localToWorld(new T.Vector3(x, GRID_HEIGHT, z)));
    }
    let slope = 0;
    for (const corner of corners) {
      bridge.worldToLocal(corner);
      slope = Math.max(slope, Math.abs(corner.x) / (-corner.z * aspect), Math.abs(corner.y) / -corner.z);
    }
    bridge.fov = T.MathUtils.radToDeg(2 * Math.atan(slope * 1.08));
    bridge.updateProjectionMatrix();
    bridgeRotation.setFromQuaternion(bridge.quaternion);
    bridgeBasePitch = bridgeRotation.x;
    bridgeRotation.y += bridgeLook.x;
    bridgeRotation.x = T.MathUtils.clamp(bridgeRotation.x + bridgeLook.y, -1.55, 1.55);
    bridge.quaternion.setFromEuler(bridgeRotation);
  }
  const pan = selectedShip ? bridgePan : overviewPan;
  camera.position.add(panOffset.set(pan.x, pan.y, 0).applyQuaternion(camera.quaternion));
  camera.updateMatrixWorld();
  const position = new T.Vector3();
  for (const { group, element, anchor } of gridLabels) {
    element.hidden = Boolean(selectedShip && group === player.group);
    position.copy(anchor);
    group.localToWorld(position).project(camera);
    element.style.left = `${(position.x + 1) * width / 2}px`;
    element.style.top = `${(1 - position.y) * height / 2}px`;
  }
}
function resize() {
  updateView();
  renderer.setSize(ui.sea.clientWidth, ui.sea.clientHeight, false);
}
new ResizeObserver(resize).observe(ui.sea);
renderFleetPreviews();
start();
const inviteCode = new URLSearchParams(location.search).get('room')?.trim().toUpperCase();
if (inviteCode === TEST_ROOM_CODE || /^[0-9A-F]{8}$/.test(inviteCode ?? '')) {
  ui['room-input'].value = inviteCode;
  connectRoom('join', inviteCode);
}
resize();
let previousFrame;
renderer.setAnimationLoop(now => {
  const elapsed = Math.min(now - (previousFrame ?? now), 50) / 1000;
  previousFrame = now;
  const dx = Number(heldCameraKeys.has('KeyD')) - Number(heldCameraKeys.has('KeyA'));
  const dy = Number(heldCameraKeys.has('KeyW')) - Number(heldCameraKeys.has('KeyS'));
  if (dx || dy) {
    const distance = ui.sea.clientHeight * .65 * elapsed / Math.hypot(dx, dy);
    panCamera(dx * distance, dy * distance);
  }
  const seconds = now / 1000;
  clockUniform.value = seconds;
  rockShips(player, seconds);
  rockShips(rival, seconds);
  if (botAim.visible) botAimFill.opacity = .26 + .11 * Math.sin(now / 95);
  const flicker = seconds * 8;
  for (const { flames, smoke, phase, base, x, z, since } of fires) {
    flames.forEach((flame, i) => {
      const height = .15 + .065 * Math.sin(flicker + phase + i * 2);
      flame.position.y = base + height * .55;
      flame.scale.set(.075, height, .075);
    });
    smoke.forEach((puff, i) => {
      const age = (seconds - since) / smokeLifetime - i / smokePuffCount;
      puff.visible = age >= 0;
      if (!puff.visible) return;
      const progress = age % 1;
      const sway = Math.sin(phase + i * 2 + progress * 4);
      puff.position.set(x + progress * (.64 + sway * .16), base + .12 + progress * 1.65,
        z + progress * sway * .23);
      puff.scale.set(.25 + progress * .91, .28 + progress * .82, 1);
      puff.material.rotation = phase + i * 1.9 + progress * .5;
      puff.material.opacity = .64 * Math.min(1, progress * 8) * (1 - progress) ** 1.5;
    });
  }
  for (let i = animations.length - 1; i >= 0; i--) {
    const item = animations[i];
    const t = Math.min(1, Math.max(0, (now - item.since) / item.ms));
    item.step(t);
    if (t === 1) {
      animations.splice(i, 1);
      item.finish();
    }
  }
  renderer.render(scene, camera);
});

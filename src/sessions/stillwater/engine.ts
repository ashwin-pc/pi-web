import type { SceneSettings } from "./settings.js";
import type { StageLayout, StageArt } from "./stage.js";
import type { IUniform } from "three";
import {
  WebGLRenderer,
  Scene,
  PerspectiveCamera,
  PlaneGeometry,
  ShaderMaterial,
  Mesh,
  Points,
  BufferGeometry,
  Float32BufferAttribute,
  CanvasTexture,
  DataTexture,
  RedFormat,
  LinearFilter,
  RepeatWrapping,
  AdditiveBlending,
  Vector3,
  Vector2,
} from "three";
import { seed, rgb } from "./paint.js";
import water from "./water.glsl?raw";
const vertex = `varying vec2 sheet;
 void main(){sheet=vec2(uv.x,1.-uv.y);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`;
const emberVertex = `uniform float pixels,clockTime,orb,ratio;uniform vec3 firelight;varying vec3 color;varying float blur;
 void main(){
  float depth=position.z, phase=position.y,nearby=1.-smoothstep(.37,1.47,depth);
  float t=clockTime*(.71+nearby*.40),a=fract(phase+t*(.018+.014*nearby));
  float angle=phase*122.+t*.62;
  float dx=position.x*min(.53*ratio,.866)+.038*sin(angle)+.014*sin(angle*2.22);
  float y=-.179+.526*a+.019*cos(1.53*angle);
  float fade=smoothstep(0.,.22,a)*(1.-smoothstep(.64,1.,a));
  fade*=smoothstep(.36,.69,length(vec2(dx,y))/orb);
  fade*=1.-smoothstep(.32,.53,abs(dx/ratio));
  float k=.5+.5*sin(t*1.23+.63*sin(t*.83)+phase*1243.);
  float brightness=(.22+.86*k*k)*(.76+.22*cos(t*2.27+phase*921.));
  blur=1.-smoothstep(.39,.73,depth);
  gl_PointSize=(7.+11.*nearby*nearby+16.*blur)*pixels;
  color=mix(firelight,vec3(1.,.89,.64),.08+.24*k)*fade*brightness;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(dx*depth,y*depth,1.-depth,1.);
 }`;
const emberFragment = `varying vec3 color;varying float blur;
 void main(){vec2 v=gl_PointCoord*2.-1.;float d=dot(v,v);float k=.168*exp(-5.*d)+.47*exp(-27.*d)+(1.-.62*blur)*exp(-mix(119.,30.,blur)*d);gl_FragColor=vec4(color*k,1.);}`;
const smooth = (x: number, l: number, r: number) => {
  let k = Math.max(0, Math.min(1, (x - l) / (r - l)));
  return k * k * (3 - 2 * k);
};
// Project the relief onto the same rays as the flat still at the neutral camera.
function distance(u: number, v: number) {
  const edge = Math.abs(u - 0.5);
  if (v > 0.571) return 1.32 / (1 + 3.87 * (v - 0.57));
  return (
    2.09 -
    0.31 * smooth(v + 0.35 * edge, 0.24, 0.415) -
    0.205 * smooth(v + 0.18 * edge, 0.38, 0.51) -
    0.255 * smooth(v + 0.08 * edge, 0.483, 0.567) -
    0.49 * smooth(edge, 0.17, 0.5) * smooth(v + 0.34 * edge, 0.477, 0.62) * (1 - smooth(v, 0.54, 0.57))
  );
}
export function create(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext) {
  const renderer = new WebGLRenderer({
    canvas,
    context: gl,
    alpha: false,
    depth: false,
    stencil: false,
    antialias: false,
    powerPreference: "low-power",
  });
  renderer.debug.onShaderError = (g, program, vs, fs) => {
    throw Error(
      [vs, fs].map((s) => g.getShaderInfoLog(s)).join(" / ") ||
        g.getProgramInfoLog(program) ||
        "Shader compilation failed",
    );
  };
  const scene = new Scene(),
    camera = new PerspectiveCamera((Math.atan(0.5) * 360) / Math.PI, 1, 0.15, 4);
  const rand = seed(11205),
    noise = new DataTexture(
      Uint8Array.from({ length: 65536 }, () => rand() * 256),
      256,
      256,
      RedFormat,
    );
  noise.minFilter = noise.magFilter = LinearFilter;
  noise.wrapS = noise.wrapT = RepeatWrapping;
  noise.needsUpdate = true;
  const u: Record<string, IUniform> = {};
  for (const [k, v] of Object.entries({
    plate: null,
    lightMap: null,
    texNoise: noise,
    pixels: 1,
    orb: 0.2,
    ratio: 1,
    clockTime: 0,
    stars: 1,
    ripples: 1,
    reflection: 1,
    lit: 1,
    mist: 1,
    firelight: new Vector3(),
    haze: new Vector3(),
    horizon: new Vector3(),
    outputSize: new Vector2(),
    hit: new Vector3(0.5, 0.75, 9),
  }))
    u[k] = { value: v };
  const surface = new PlaneGeometry(1, 1, 112, 58),
    cloud = new BufferGeometry();
  cloud.setAttribute(
    "position",
    new Float32BufferAttribute(
      Array.from({ length: 320 }, () => [2 * rand() - 1, rand(), 0.41 + rand() * 1.09]).flat(),
      3,
    ),
  );
  const lake = new Mesh(
    surface,
    new ShaderMaterial({
      uniforms: u,
      vertexShader: vertex,
      fragmentShader: water,
      depthTest: false,
      depthWrite: false,
    }),
  );
  const dust = new Points(
    cloud,
    new ShaderMaterial({
      uniforms: u,
      vertexShader: emberVertex,
      fragmentShader: emberFragment,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: AdditiveBlending,
    }),
  );
  dust.frustumCulled = lake.frustumCulled = false;
  dust.renderOrder = 1;
  scene.add(lake, dust);
  let width = 0,
    height = 0,
    density = 0,
    dx = 0,
    dy = 0,
    lastStyle: SceneSettings | undefined,
    span = 0;
  function texture(k: string, image: HTMLCanvasElement) {
    if (u[k].value?.image === image) return;
    u[k].value?.dispose();
    u[k].value = new CanvasTexture(image);
  }
  function render(
    layout: StageLayout,
    art: StageArt,
    s: SceneSettings,
    frame: { dpr: number; x: number; y: number; time: number; dt: number; hit: { x: number; y: number; t: number } },
  ) {
    const { w, h, diameter, stretch } = layout,
      { dpr, x, y, time, dt, hit } = frame;
    texture("plate", art.land);
    texture("lightMap", art.light);
    if (lastStyle !== s) {
      for (const k of ["horizon", "haze", "firelight"] as const) u[k].value.fromArray(rgb(s[k]).map((v) => v / 255));
      for (const k of ["stars", "mist", "ripples", "reflection"] as const) u[k].value = s[k] / 50;
      lastStyle = s;
    }
    const ratio = w / h;
    if (width !== w || height !== h || density !== dpr || span !== stretch) {
      width = w;
      height = h;
      density = dpr;
      span = stretch;
      renderer.setSize(Math.round(w * dpr), Math.round(h * dpr), false);
      u.outputSize.value.set(canvas.width, canvas.height);
      u.pixels.value = dpr;
      camera.aspect = u.ratio.value = ratio;
      camera.updateProjectionMatrix();
      const { position, uv } = surface.attributes;
      for (let i = 0; i < uv.count; i++) {
        const a = uv.getX(i),
          b = 1 - uv.getY(i),
          z = distance(a, b);
        position.setXYZ(i, (a - 0.5) * stretch * 1.018 * z, (0.5 - b) * 1.018 * z, 1 - z);
      }
      position.needsUpdate = true;
    }
    const lit = s.mascot && diameter > 0;
    u.lit.value = lit ? 1 : 0;
    u.orb.value = Math.max(0.11, diameter / h);
    cloud.setDrawRange(0, lit ? Math.round((1.23 + 0.82 * Math.min(2.2, ratio)) * s.embers) : 0);
    const decay = 1 - Math.exp(-dt * 3.6);
    dx += (x * 0.022 * Math.min(1.2, ratio) - dx) * decay;
    dy += (y * 0.009 - dy) * decay;
    const cx = dx + 0.0064 * Math.sin(time * 0.28),
      cy = dy + 0.0022 * Math.sin(time * 0.447);
    camera.position.set(cx, cy, 1);
    camera.setViewOffset(ratio, 1, -cx, cy, ratio, 1);
    u.clockTime.value = time;
    u.hit.value.set(hit.x, hit.y, time - hit.t);
    renderer.render(scene, camera);
  }
  return {
    render,
    dispose() {
      surface.dispose();
      cloud.dispose();
      noise.dispose();
      lake.material.dispose();
      dust.material.dispose();
      u.plate.value?.dispose();
      u.lightMap.value?.dispose();
      renderer.dispose();
    },
  };
}

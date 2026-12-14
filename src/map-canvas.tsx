import { useEffect, useImperativeHandle, useRef, type Ref } from "react";
import type { MapSample } from "./vector-map";

/** SVG 覆盖层将当前视口传给画布，Alt 拖动不触发整棵 React 树更新。 */
export interface MapRenderer {
  /** 按世界坐标视口绘制一个帧。 */ draw: (view: { x: number; y: number; width: number; height: number }) => void;
}
/** WebGL 点渲染器，设备不支持 WebGL 时使用同一套 Canvas 2D 绘制。 */
export function MapCanvas({ sample, selected, top, zoom, origin, renderer }: {
  /** 样本和二维世界坐标。 */ sample: MapSample;
  /** 已选中的样本下标。 */ selected: Set<number>;
  /** 图例中最常见的分类。 */ top: string[];
  /** 当前放大倍数。 */ zoom: number;
  /** 当前视口中心。 */ origin: number[];
  /** 父级拖动时直接调用的绘制入口。 */ renderer: Ref<MapRenderer>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null), redraw = useRef<MapRenderer["draw"]>(() => {});
  const currentView = useRef({ x: origin[0]! - 320 / zoom, y: origin[1]! - 175 / zoom, width: 640 / zoom, height: 350 / zoom });
  useImperativeHandle(renderer, () => ({ draw: (view) => { currentView.current = view; redraw.current(view); } }), []);
  useEffect(() => {
    const element = canvas.current!;
    let surface = element, gl = surface.getContext("webgl", { alpha: true, antialias: true }), context: CanvasRenderingContext2D | null = null;
    const host = element.parentElement!;
    /** 从主题图例解析 RGB 颜色，浅色深色始终与图例一致。 */
    function colors() {
      return Array.from({ length: 9 }, (_, index) => {
        const swatch = document.createElement("span"); swatch.className = "map-key tone-" + index; host.appendChild(swatch);
        const rgb = getComputedStyle(swatch).backgroundColor.match(/[\d.]+/g)?.map(Number) ?? [81, 64, 186]; swatch.remove();
        return rgb.slice(0, 3).map((n) => n / 255);
      });
    }
    const colorFor = (i: number) => sample.groups ? sample.groups[i] === null ? 8 : Math.max(0, top.includes(sample.groups[i]!) ? top.indexOf(sample.groups[i]!) : 7) : 0;
    let palette = colors();
    let minScore = Infinity, maxScore = -Infinity;
    for (const score of sample.scores ?? []) if (score != null) { minScore = Math.min(minScore, score); maxScore = Math.max(maxScore, score); }
    const points = new Float32Array(sample.ids.length * 7);
    function fill() {
      sample.positions.forEach(([x, y], i) => {
        const score = sample.scores?.[i];
        const ratio = score == null ? 0 : (score - minScore) / (maxScore - minScore || 1);
        const c = sample.scores ? score == null ? palette[8]! : palette[0]!.map((value, channel) => value * (1 - ratio) + palette[4]![channel]! * ratio) : palette[colorFor(i)]!;
        const alpha = sample.matches && !sample.matches[i] && !selected.has(i) ? .2 : .9;
        points.set([x!, y!, c[0]!, c[1]!, c[2]!, alpha, selected.has(i) ? 10 : sample.matches?.[i] ? 8 : sample.ids.length > 2000 ? 4 : 6], i * 7);
      });
    }
    fill();
    let program: WebGLProgram | null = null, buffer: WebGLBuffer | null = null, frame = 0;
    if (gl) {
      /** 着色器编译失败时回退到 Canvas，不让图表消失。 */
      const shader = (type: number, source: string) => {
        const sh = gl!.createShader(type)!; gl!.shaderSource(sh, source); gl!.compileShader(sh);
        if (!gl!.getShaderParameter(sh, gl!.COMPILE_STATUS)) { gl!.deleteShader(sh); throw new Error("shader"); } return sh;
      };
      try {
        const vs = shader(gl.VERTEX_SHADER, "attribute vec2 p;attribute vec4 c;attribute float s;uniform vec4 v;uniform float d;varying vec4 color;void main(){vec2 q=(p-v.xy)/v.zw;gl_Position=vec4(q.x*2.0-1.0,1.0-q.y*2.0,0.0,1.0);gl_PointSize=s*d;color=c;}");
        const fs = shader(gl.FRAGMENT_SHADER, "precision mediump float;varying vec4 color;void main(){if(distance(gl_PointCoord,vec2(.5))>.5)discard;gl_FragColor=color;}");
        program = gl.createProgram()!; gl.attachShader(program, vs); gl.attachShader(program, fs); gl.linkProgram(program);
        gl.deleteShader(vs); gl.deleteShader(fs);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error("program");
        buffer = gl.createBuffer(); gl.useProgram(program); gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, points, gl.DYNAMIC_DRAW);
        for (const [name, size, offset] of [["p", 2, 0], ["c", 4, 2], ["s", 1, 6]] as const) {
          const attr = gl.getAttribLocation(program, name); gl.enableVertexAttribArray(attr); gl.vertexAttribPointer(attr, size, gl.FLOAT, false, 28, offset * 4);
        }
        gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      } catch {
        gl.deleteProgram(program); gl.deleteBuffer(buffer); gl = null;
      }
    }
    if (!gl) {
      // 浏览器一旦创建 WebGL 上下文就不能改为 2D，因此使用单独的回退画布。
      surface = document.createElement("canvas"); surface.className = "map-canvas"; host.prepend(surface); element.hidden = true;
      context = surface.getContext("2d");
    }
    const paint = (view: typeof currentView.current) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const rect = host.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
        const width = Math.round(rect.width * dpr), height = Math.round(rect.height * dpr);
        if (surface.width !== width) surface.width = width; if (surface.height !== height) surface.height = height;
        if (gl && program) {
          gl.viewport(0, 0, width, height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
          gl.uniform4f(gl.getUniformLocation(program, "v"), view.x, view.y, view.width, view.height);
          gl.uniform1f(gl.getUniformLocation(program, "d"), dpr); gl.drawArrays(gl.POINTS, 0, sample.ids.length);
        } else if (context) {
          context.clearRect(0, 0, width, height);
          for (let i = 0; i < sample.ids.length; i++) {
            const p = i * 7, x = (points[p]! - view.x) / view.width * width, y = (points[p + 1]! - view.y) / view.height * height;
            context.fillStyle = "rgba(" + [points[p + 2]! * 255, points[p + 3]! * 255, points[p + 4]! * 255, points[p + 5]!].join(",") + ")";
            context.beginPath(); context.arc(x, y, points[p + 6]! * dpr / 2, 0, Math.PI * 2); context.fill();
          }
        }
      });
    };
    redraw.current = paint;
    const resize = new ResizeObserver(() => paint(currentView.current)); resize.observe(host);
    const theme = new MutationObserver(() => {
      palette = colors(); fill();
      if (gl && buffer) { gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferData(gl.ARRAY_BUFFER, points, gl.DYNAMIC_DRAW); }
      paint(currentView.current);
    }); theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style"] });
    paint(currentView.current);
    return () => {
      cancelAnimationFrame(frame); resize.disconnect(); theme.disconnect();
      if (gl) { gl.deleteBuffer(buffer); gl.deleteProgram(program); }
      if (surface !== element) { surface.remove(); element.hidden = false; }
      redraw.current = () => {};
    };
  }, [sample, selected, top.join("|")]);
  useEffect(() => { currentView.current = { x: origin[0]! - 320 / zoom, y: origin[1]! - 175 / zoom, width: 640 / zoom, height: 350 / zoom }; redraw.current(currentView.current); }, [origin, zoom]);
  return <canvas className="map-canvas" ref={canvas} aria-hidden="true" />;
}

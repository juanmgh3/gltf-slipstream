// Draws every dot of a frame in one instanced call: ellipses with a soft edge.

const STRIDE = 10; // x, y, rx, ry, cos, sin, r, g, b, a

const VERTEX = `#version 300 es
in vec2 corner;
in vec4 place;
in vec2 turn;
in vec4 tint;
uniform vec2 size;
out vec2 at;
out vec4 color;
void main() {
  vec2 reach = place.zw + 1.0;
  at = corner * reach / place.zw;
  vec2 p = corner * reach;
  p = vec2(p.x * turn.x - p.y * turn.y, p.x * turn.y + p.y * turn.x) + place.xy;
  gl_Position = vec4(p.x / size.x * 2.0 - 1.0, 1.0 - p.y / size.y * 2.0, 0.0, 1.0);
  color = tint;
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec2 at;
in vec4 color;
out vec4 result;
void main() {
  float d = length(at);
  float soft = fwidth(d);
  float a = color.a * (1.0 - smoothstep(1.0 - soft, 1.0 + soft, d));
  result = vec4(color.rgb * a, a);
}`;

export interface DotPainter {
  software: boolean; // no graphics card: every frame is drawn by the processor
  add: (x: number, y: number, rx: number, ry: number, angle: number, rgb: ArrayLike<number>, alpha: number) => void;
  flush: (width: number, height: number) => void;
}

export function createDotPainter(canvas: HTMLCanvasElement): DotPainter | null {
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, premultipliedAlpha: true });
  if (!gl) return null;
  const named = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = String(gl.getParameter(named ? named.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const corner = gl.getAttribLocation(program, 'corner');
  gl.enableVertexAttribArray(corner);
  gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);

  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  for (const [name, count, offset] of [['place', 4, 0], ['turn', 2, 4], ['tint', 4, 6]] as const) {
    const slot = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(slot);
    gl.vertexAttribPointer(slot, count, gl.FLOAT, false, STRIDE * 4, offset * 4);
    gl.vertexAttribDivisor(slot, 1);
  }
  const size = gl.getUniformLocation(program, 'size');
  let data = new Float32Array(9000 * STRIDE);
  let count = 0;

  return {
    software: /swiftshader|llvmpipe|basic render/i.test(renderer),
    add(x, y, rx, ry, angle, rgb, alpha) {
      if ((count + 1) * STRIDE > data.length) {
        const grown = new Float32Array(data.length * 2);
        grown.set(data);
        data = grown;
      }
      const at = count++ * STRIDE;
      data[at] = x;
      data[at + 1] = y;
      data[at + 2] = rx;
      data[at + 3] = ry;
      data[at + 4] = angle ? Math.cos(angle) : 1;
      data[at + 5] = angle ? Math.sin(angle) : 0;
      data[at + 6] = rgb[0] / 255;
      data[at + 7] = rgb[1] / 255;
      data[at + 8] = rgb[2] / 255;
      data[at + 9] = alpha;
    },
    flush(width, height) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (count > 0) {
        gl.uniform2f(size, width, height);
        gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, count * STRIDE), gl.STREAM_DRAW);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
      }
      count = 0;
    },
  };
}

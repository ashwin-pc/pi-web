// Assembly container: uint32 LE JSON length, validated metadata, then exact STLs.
// Metadata is server-validated; still bound framing and allocations in the iframe.
function createAssemblyDecoder({ size, onPart, onTriangle, onProgress, onManifest }) {
  let header = new Uint8Array(4), filled = 0, metadata = null, manifest,
    index = 0, decoder, remaining = 0, received = 0, count = 0;
  function startPart() {
    if (index >= manifest.parts.length) return;
    const part = manifest.parts[index];
    onPart(part);
    remaining = part.size;
    decoder = createStlDecoder({ size: remaining, onTriangle, onProgress() {} });
  }
  return {
    get count() { return count + (decoder?.count || 0); },
    consume(chunk) {
      received += chunk.length;
      if (received > size || size > 128 * 1048576) throw Error("Assembly payload exceeds its size budget.");
      let offset = 0;
      while (offset < chunk.length) {
        if (!manifest) {
          const take = Math.min(header.length - filled, chunk.length - offset);
          header.set(chunk.subarray(offset, offset + take), filled);
          offset += take; filled += take;
          if (filled !== header.length) continue;
          if (!metadata) {
            const length = new DataView(header.buffer).getUint32(0, true);
            if (!length || length > 65536) throw Error("Invalid assembly metadata size.");
            metadata = true; header = new Uint8Array(length); filled = 0;
          } else {
            manifest = JSON.parse(new TextDecoder().decode(header));
            if (typeof manifest.error === "string") throw Error(manifest.error);
            if (!Array.isArray(manifest.parts) || !manifest.parts.length || manifest.parts.length > 64 || manifest.parts.some((p) => !Number.isSafeInteger(p.size) || p.size <= 0) || 4 + header.length + manifest.parts.reduce((sum, p) => sum + p.size, 0) !== size) throw Error("Invalid assembly resource list.");
            onManifest(manifest); startPart();
          }
          continue;
        }
        if (index >= manifest.parts.length) throw Error("Unexpected assembly bytes.");
        const take = Math.min(remaining, chunk.length - offset);
        decoder.consume(chunk.subarray(offset, offset + take));
        offset += take; remaining -= take;
        if (!remaining) {
          decoder.finish(); count += decoder.count; decoder = null; index++;
          startPart();
        }
      }
      onProgress(this.count, received);
    },
    finish() {
      if (received !== size || !manifest || index !== manifest.parts.length) throw Error("Incomplete assembly resource.");
    },
  };
}
// Compile once per manifest. Every translation is in world axes and declared
// units; group motion never rotates either a child translation or its geometry.
function compileAssemblyMotion(manifest) {
  const groups = new Map((manifest.groups || []).map((group) => [group.id, group]));
  return new Map(manifest.parts.map((part) => {
    const steps = [part];
    let group = groups.get(part.group);
    while (group) { steps.push(group); group = groups.get(group.parent); }
    const motion = steps.map((node) => ({ offset: node.explode, interval: node.interval || [0, 1] }));
    // Piecewise-linear sums can reverse direction. All interval boundaries,
    // not only endpoints, are required for an exact full-motion envelope.
    const times = new Set([0, 1, ...motion.flatMap((step) => step.interval)]);
    const offsets = [...times].map((time) => assemblyOffset(motion, time));
    return [part.id, { motion, min: [0,1,2].map((k) => Math.min(...offsets.map((v) => v[k]))), max: [0,1,2].map((k) => Math.max(...offsets.map((v) => v[k]))) }];
  }));
}
function assemblyOffset(motion, progress) {
  const result = [0,0,0];
  for (const step of motion) {
    const [start, end] = step.interval;
    const fraction = Math.max(0, Math.min(1, (progress - start) / (end - start)));
    for (let k = 0; k < 3; k++) result[k] += step.offset[k] * fraction;
  }
  return result;
}
function assemblyRotation(q) {
  const [x,y,z,w] = q;
  return [1-2*(y*y+z*z),2*(x*y+z*w),2*(x*z-y*w),2*(x*y-z*w),1-2*(x*x+z*z),2*(y*z+x*w),2*(x*z+y*w),2*(y*z-x*w),1-2*(x*x+y*y)];
}
function assemblyPoint(part, x, y, z) {
  const r = part.rotation, t = part.assembled.translation;
  return [r[0]*x+r[3]*y+r[6]*z+t[0], r[1]*x+r[4]*y+r[7]*z+t[1], r[2]*x+r[5]*y+r[8]*z+t[2]];
}
// The original selected stream authorizes only the manifest. The extension
// derives a bounded package after consent, never accepts browser resource URLs.
function loadAssemblySource(event, ui) {
  const original = event.ports[0];
  let received = 0, accepted = false, closed = false;
  const fail = (error) => {
    ui.error(String(error));
    document.querySelector("#status").textContent = String(error);
    document.querySelector("#waiting").hidden = true;
    original.postMessage({ type: "error", error: String(error) });
  };
  const derived = (incoming) => {
    if (incoming.source !== parent || incoming.data?.type !== "pi-artifact-derived" || incoming.ports.length !== 1) return;
    if (accepted || closed) { incoming.ports[0].close(); return; }
    accepted = true;
    window.removeEventListener("message", derived);
    if (!Number.isSafeInteger(incoming.data.size) || incoming.data.size < 4 || incoming.data.size > 128 * 1048576) { incoming.ports[0].close(); fail("Invalid assembly payload size."); return; }
    ui.setSize(incoming.data.size);
    const wrapped = { data: { ...incoming.data, assembly: true }, ports: incoming.ports };
    // Reuse source progress/unload UI, but keep release on the original port.
    try { initializeStlRenderer(wrapped, ui); } catch (error) { fail(error.message); }
  };
  window.addEventListener("message", derived);
  window.addEventListener("pagehide", () => { closed = true; original.postMessage({type:"derive-cancel"}); original.postMessage({type:"release"}); original.close(); window.removeEventListener("message", derived); });
  consumeStlSource(event, {
    onOpen(_port, size) { if (size > 65536) throw Error("Assembly manifest exceeds 64 KiB."); },
    onChunk(bytes) { received += bytes.length; if (received > 65536) throw Error("Assembly manifest exceeds 64 KiB."); return {}; },
    onEnd() {
      if (received !== event.data.size) throw Error("Incomplete assembly manifest.");
      // complete must reach the host before the derived request.
      setTimeout(() => { if (!closed) original.postMessage({type:"derive"}); }, 0);
      return {};
    },
    onDeriveStatus() { document.querySelector("#status").textContent = "Validating and packaging assembly parts…"; },
    onDeriveError: fail, onError: (error) => fail(error.message), isFailed: () => closed,
  }, { progress() {}, complete() {} });
}

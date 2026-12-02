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
// Assembly-owned presentation stays separate from the shared STL drawing path.
function renderAssemblyInfo(manifest) {
  document.querySelector("#up-axis").value = manifest.upAxis;
  const list = document.createElement("ul");
  const appendBranch = (container, parent) => {
    for (const group of manifest.groups || []) if (group.parent === parent) {
      const item = document.createElement("li"), details = document.createElement("details"), summary = document.createElement("summary"), children = document.createElement("ul");
      details.open = true; summary.textContent = `${group.name || group.id} · ${group.interval[0]}–${group.interval[1]}`;
      appendBranch(children, group.id); details.append(summary, children); item.append(details); container.append(item);
    }
    for (const part of manifest.parts) if (part.group === parent) {
      const item = document.createElement("li"); item.textContent = part.name; item.style.color = part.color; container.append(item);
    }
  };
  appendBranch(list, undefined);
  const note = document.createElement("p");
  note.textContent = `Assembly units: ${manifest.units}. Bounds show the full motion envelope. Explosions are cumulative world-axis translations; group and part intervals stage the motion. Feature outlines are unavailable for assemblies.`;
  document.querySelector(".information").prepend(note, list);
}
function bindAssemblyControls({ render, isReady, isFailed }) {
  let progress = 0, playing = false, direction = 1, animationFrame = 0, previousFrame = 0;
  const edgeToggle = document.querySelector("#outlines");
  edgeToggle.disabled = true;
  edgeToggle.closest("label").hidden = true;
  document.querySelector("#edge-status").textContent = "Feature outlines are unavailable for assemblies.";
  const slider = document.querySelector("#assembly-progress"), play = document.querySelector("#assembly-play");
  const sync = () => { slider.value = String(progress); document.querySelector("#assembly-percent").textContent = `${Math.round(progress*100)}%`; play.textContent = playing ? "Pause" : "Play"; document.querySelector("#assembly-reverse").title = direction > 0 ? "Reverse direction (currently exploding)" : "Reverse direction (currently assembling)"; render(); };
  const stop = () => { playing = false; cancelAnimationFrame(animationFrame); previousFrame = 0; };
  const tick = (now) => {
    if (!playing || isFailed()) { stop(); return; }
    if (previousFrame) progress = Math.max(0, Math.min(1, progress + direction * Math.min(now-previousFrame,100)/2500));
    previousFrame = now;
    if (progress === (direction > 0 ? 1 : 0)) stop();
    sync(); if (playing) animationFrame = requestAnimationFrame(tick);
  };
  slider.oninput = () => { stop(); progress = Number(slider.value); sync(); };
  play.onclick = () => {
    if (!isReady()) return;
    if (playing) stop(); else { if (progress === (direction > 0 ? 1 : 0)) direction *= -1; playing = true; animationFrame = requestAnimationFrame(tick); }
    sync();
  };
  document.querySelector("#assembly-reverse").onclick = () => { direction *= -1; sync(); };
  document.querySelector("#assembly-reset").onclick = () => { stop(); progress = 0; sync(); };
  document.querySelector("#assembly-end").onclick = () => { stop(); progress = 1; sync(); };
  window.addEventListener("pagehide", stop);
  // No autoplay, including for reduced-motion users. Explicit playback only.
  return { get progress() { return progress; } };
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

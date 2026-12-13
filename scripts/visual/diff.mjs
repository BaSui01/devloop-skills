import { PNG } from "pngjs";

export function pixelDiff(expected, actual, { width, height }) {
  // Validate the PNG dimensions before decoding project-controlled baseline data.
  for (const png of [expected, actual]) {
    if (png.length < 24 || png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height) {
      throw new Error("Screenshot dimensions differ from the requested viewport");
    }
  }
  const left = PNG.sync.read(expected);
  const right = PNG.sync.read(actual);
  const diff = new PNG({ width, height });
  let changed = 0;
  for (let i = 0; i < left.data.length; i += 4) {
    const same = left.data.readUInt32BE(i) === right.data.readUInt32BE(i);
    if (!same) changed++;
    const fade = 185 + Math.round(right.data[i + 1] * 0.25);
    diff.data[i] = same ? fade : 245;
    diff.data[i + 1] = same ? fade : 0;
    diff.data[i + 2] = same ? fade : 90;
    diff.data[i + 3] = 255;
  }
  return { changed, ratio: changed / (width * height), png: PNG.sync.write(diff) };
}

export function measurementDiff(expected, actual) {
  const changes = [];
  for (const [selector, element] of Object.entries(actual)) {
    const before = expected[selector];
    const compare = (name, from, to) => {
      if (from !== to) changes.push({ selector, property: name, before: from, after: to });
    };
    for (const group of ["rect", "styles"]) {
      for (const [key, value] of Object.entries(element[group])) {
        compare(group + "." + key, before[group][key], value);
      }
    }
    for (const key of ["overflowX", "overflowY"]) compare(key, before[key], element[key]);
  }
  return changes;
}

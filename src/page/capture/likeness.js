// Is this the same video? Two copies of a page are compared by a picture: the
// person's player is drawn very small at the moment of the click, and the copy
// at the same moment of its video.

export const WIDTH = 32;
export const HEIGHT = 18;

/** The brightness of the video's present frame as WIDTH × HEIGHT numbers from 0 to 255, or null when it cannot be read. */
export function pictureOf(video) {
  if (!video.videoWidth || video.readyState < 2) return null;
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  try {
    context.drawImage(video, 0, 0, WIDTH, HEIGHT);
    const { data } = context.getImageData(0, 0, WIDTH, HEIGHT);
    return Array.from({ length: WIDTH * HEIGHT }, (_, i) => Math.round(0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]));
  } catch {
    return null; // a file from another site: the browser does not let the page read it
  }
}

const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;

/** How much there is to see: near 0 for a black or single-coloured picture, which is like any other. */
export function detail(picture) {
  const m = mean(picture);
  return Math.sqrt(mean(picture.map((v) => (v - m) ** 2)));
}

/** 1 for the same picture, near 0 for an unrelated one. Not disturbed by another resolution or compression. */
export function likeness(a, b) {
  const ma = mean(a);
  const mb = mean(b);
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    ab += (a[i] - ma) * (b[i] - mb);
    aa += (a[i] - ma) ** 2;
    bb += (b[i] - mb) ** 2;
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
}

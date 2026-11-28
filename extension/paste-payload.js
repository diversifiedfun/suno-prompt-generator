// paste-payload.js — builds the suno-fill message the Set tab sends to the
// Suno content script. Pure: reads the track, returns a new object.

export function buildSetPastePayload(track) {
  return {
    type: "suno-fill",
    title: track.title || "",
    style: track.style,
    lyrics: track.lyrics || track.structure,
    exclude: track.exclude || "",
  };
}

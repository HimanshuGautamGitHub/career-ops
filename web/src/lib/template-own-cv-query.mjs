// Fork addition: the query-string fragment the template gallery appends to a
// preview URL to ask for the candidate's own CV. Its own file because the
// browser bundle imports it and template-own-cv.mjs reads the file system.

/**
 * @param {"mine" | "sample" | undefined} source
 * @returns {string}
 */
export function previewSourceQuery(source) {
  return source === "mine" ? "&source=mine" : "";
}

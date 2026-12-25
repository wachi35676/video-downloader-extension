// The two halves of the on-video button live in different worlds of the same
// page and talk through DOM events: the button (isolated world) asks, the
// site's script (MAIN world) answers. Details are JSON strings.
//
// ASK is dispatched on the <video> itself and is cancelable: a site script
// that will answer calls preventDefault(), so no answer has to be waited for
// on sites that have none.

export const ASK = "vdl:ask"; //       detail: { n }            target: the <video>
export const ANSWER = "vdl:answer"; // detail: { n, source, error }   target: window

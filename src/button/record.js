// Recording a video while its page plays it, for sites that leave no other way
// (src/page/capture). The button offers it after a failure and needs to know:
//
//   whyNot(video)    null when this one could be recorded
//   lookAt(video)    what it is recognised by after the page was loaded again
//   elementAt(path)  … and which one it then is
//
// Not in this edition yet: nothing can be recorded.

export const whyNot = () => "unsupported";
export const lookAt = () => null;
export const elementAt = () => null;

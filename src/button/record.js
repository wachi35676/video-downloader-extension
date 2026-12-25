// Recording a video while its page plays it, for sites that leave no other way:
//   whyNot(video)    null when this one could be recorded
//   lookAt(video)    what it is recognised by after the page was loaded again
//   elementAt(path)  … and which one it then is

export { elementAt, lookAt, whyNot } from "../page/capture/look.js";

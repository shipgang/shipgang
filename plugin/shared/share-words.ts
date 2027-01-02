// The switch for sessions opened later, in the same words on the board and in the pane.
export const SHARE_NEW = "Share new sessions automatically";
/** where: on which side of this line the open sessions stand; absent when none is listed. */
export const shareNewHint = (where?: "above" | "below") =>
  "Each session you open later can get messages from your other machines." + (where ? ` The ones ${where} keep their own setting.` : "");

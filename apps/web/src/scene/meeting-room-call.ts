import { create } from "zustand";

// The Meeting Room (over a Floor's 3D view, office-view.tsx): the Owner
// calls the whole Floor to the meeting room, to think an idea through,
// start work or hear a Status update with them there, on the Manager
// Screen the table opens. The Floor gathers round the table as it does for
// a Grilling Session (grilling-walks.ts), the Manager seated with the
// whiteboard behind it, and stays until the Owner sends it back to its
// desks or leaves the Floor; closing the screen leaves them there. A
// Grilling Session started from it keeps everyone where they are. The call
// is the page's alone: nothing is kept, and work never waits for it.

export interface MeetingRoomCallState {
  /** The Floor called to its meeting room, if any. */
  readonly floorId: string | undefined;
  /** Every Agent of `floorId` to the meeting room. */
  readonly call: (floorId: string) => void;
  /** The meeting is over: back to their desks. */
  readonly end: () => void;
}

export const useMeetingRoomCall = create<MeetingRoomCallState>()((set) => ({
  floorId: undefined,
  call: (floorId) => {
    set({ floorId });
  },
  end: () => {
    set({ floorId: undefined });
  },
}));

/** The session id a Meeting Room call gathers under: no Grilling Session's. */
export const meetingRoomSessionId = 0;

/** Back to how it starts, for tests. */
export function resetMeetingRoomCall(): void {
  useMeetingRoomCall.setState({ floorId: undefined });
}

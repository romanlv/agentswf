import { defineLab } from "@agentswf/lab";

// The project is examples/, the package holding agentswf: edit's globs are relative to it.
export default defineLab({
  loops: {
    desk: {
      dataset: "tricky",
      brief: "./tricky/brief.md",
      edit: {
        allow: ["refund-desk/*.ts"],
        // days.ts counts the days the trials check against; shop.ts and helpdesk.ts are what
        // the cases fake.
        deny: ["refund-desk/days.ts", "refund-desk/shop.ts", "refund-desk/helpdesk.ts"],
      },
    },
  },
});

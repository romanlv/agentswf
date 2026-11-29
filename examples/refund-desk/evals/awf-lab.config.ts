import { defineLab } from "@agentswf/lab";

export default defineLab({
  loops: {
    desk: {
      dataset: "tricky",
      brief: "./tricky/brief.md",
      edit: {
        allow: ["*.ts"],
        // days.ts counts the days the trials check against; shop.ts and helpdesk.ts are what
        // the cases fake.
        deny: ["days.ts", "shop.ts", "helpdesk.ts"],
      },
    },
  },
});

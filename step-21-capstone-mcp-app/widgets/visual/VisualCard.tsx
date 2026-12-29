import { Notice, Panel } from "../shared/components";
import { plain } from "../shared/untrusted";
import { useSlateApp } from "../shared/use-slate-app";
import { VisualBody } from "../shared/visual/VisualBody";
import { safeIcons } from "../shared/visual/safe-icons";
import { useMemo } from "react";
import type { Icon, Visual } from "../shared/visual/types";

// A picture the assistant wrote for this chat (draw_visual). The description is
// the tool's own input, so it is not sent back a second time. The page waits for
// the result, because that means the server has checked it.
export function VisualCard() {
  const { connectError, input, result, cancelled } = useSlateApp("Slate visual");
  const icons = useMemo(() => safeIcons(result?._meta?.["slate/icons"]), [result]);
  if (connectError) return <Notice kind="error">{connectError.message}</Notice>;
  if (cancelled) return <Notice kind="note">The drawing was stopped.</Notice>;
  if (!result || !input) return <Notice kind="loading">Drawing…</Notice>;
  // The assistant gets the reasons and can draw it again, so they aren't for the student.
  if (result.isError) return <Notice kind="note">This drawing didn't work.</Notice>;
  return <VisualView visual={input.arguments as unknown as Visual} icons={icons} />;
}

export function VisualView({ visual: v, icons }: { visual: Visual; icons?: Record<string, Icon> }) {
  return (
    <Panel title={plain(v.title)}>
      <VisualBody visual={v} icons={icons} />
    </Panel>
  );
}

import { Tooltip } from "@mui/material";
import { TriangleAlert } from "lucide-react";

// The client warning as it appears in the header. The text is cut after two lines; the full text is in the tooltip.
export default function WarningPill({ message, block = false }) {
  return (
    <Tooltip title={message} arrow enterTouchDelay={0} leaveTouchDelay={8000}>
      <span className={block ? "dz-warn dz-warn-block" : "dz-warn"} role="status">
        <TriangleAlert size={15} aria-hidden="true" />
        <span className="dz-warn-text">{message}</span>
      </span>
    </Tooltip>
  );
}

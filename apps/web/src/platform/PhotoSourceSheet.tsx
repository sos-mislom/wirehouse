import { flushSync } from "react-dom";
import { Button } from "../ui";
import { SidePanel } from "../ui/SidePanel";
import "./photo-source-sheet.css";

export function PhotoSourceSheet({
  onClose,
  onChoose,
}: {
  onClose: () => void;
  onChoose: (source: "camera" | "file") => void;
}) {
  const choose = (source: "camera" | "file") => {
    // Release the modal's inert layer before activating the real file input,
    // while keeping the user's gesture for the system camera/file chooser.
    flushSync(onClose);
    onChoose(source);
  };
  return (
    <SidePanel title="Добавить фотографию" placement="bottom" onClose={onClose}>
      <div className="photo-source-actions">
        <Button variant="plain" onClick={() => choose("camera")}>
          <svg
            viewBox="0 0 24 24"
            width="24"
            height="24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M4 6h4l2-3h4l2 3h4v15H4Z" />
            <circle cx="12" cy="13" r="4" />
          </svg>
          <span>Снять фото</span>
        </Button>
        <Button variant="plain" onClick={() => choose("file")}>
          <svg
            viewBox="0 0 24 24"
            width="24"
            height="24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M3 6h7l2 3h9v12H3Z" />
            <path d="M3 6V3h7l2 3h7v3" />
          </svg>
          <span>Выбрать файл</span>
        </Button>
      </div>
    </SidePanel>
  );
}

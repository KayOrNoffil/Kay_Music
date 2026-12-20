import { useRef, useState } from "react";
import { resolveModalEnterBehavior } from "../keyboard-shortcuts";
import { Button } from "./Button";
import { Dialog } from "./Dialog";

export interface PlaylistModalProps {
  mode: "create" | "edit";
  initialName: string;
  initialDescription: string;
  onSubmit: (name: string, description: string) => Promise<boolean>;
  onClose: () => void;
}

export function PlaylistModal(props: PlaylistModalProps) {
  const [name, setName] = useState(props.initialName);
  const [description, setDescription] = useState(props.initialDescription);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const dirty =
    name !== props.initialName || description !== props.initialDescription;

  const requestClose = () => {
    if (
      dirty &&
      typeof window !== "undefined" &&
      !window.confirm("Закрыть без сохранения?")
    ) {
      return;
    }
    props.onClose();
  };

  const submit = async () => {
    if (submitting) {
      return; // double-click protection
    }
    setSubmitting(true);
    const ok = await props.onSubmit(name, description);
    setSubmitting(false);
    if (ok) {
      props.onClose();
    } else {
      setError("ВВЕДИТЕ НАЗВАНИЕ ПЛЕЙЛИСТА");
    }
  };

  return (
    <Dialog
      labelledBy="playlist-modal-title"
      onRequestClose={requestClose}
      initialFocusRef={nameRef}
      selectInitialFocus
    >
      <p id="playlist-modal-title" className="eyebrow modal-kicker">
        {props.mode === "create" ? "NEW PLAYLIST" : "EDIT PLAYLIST"}
      </p>
      <form
        className="modal-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <input
          ref={nameRef}
          type="text"
          className="modal-input"
          placeholder="НАЗВАНИЕ ПЛЕЙЛИСТА"
          value={name}
          maxLength={120}
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
          }}
          aria-label="Playlist name"
        />
        <textarea
          className="modal-input modal-textarea"
          placeholder="ОПИСАНИЕ (НЕОБЯЗАТЕЛЬНО)"
          value={description}
          maxLength={500}
          rows={2}
          onChange={(event) => setDescription(event.target.value)}
          onKeyDown={(event) => {
            // Enter in the description inserts a newline; it never submits
            // the modal (QA-021).
            if (
              event.key === "Enter" &&
              resolveModalEnterBehavior("TEXTAREA") === "newline"
            ) {
              event.stopPropagation();
            }
          }}
          aria-label="Playlist description"
        />
        {error && <p className="modal-error">{error}</p>}
        <div className="modal-actions">
          <Button variant="ghost" type="button" onClick={requestClose}>
            CANCEL
          </Button>
          <Button type="submit" disabled={submitting}>
            {props.mode === "create" ? "CREATE" : "SAVE"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import { useEffect, useState } from "react";

export type ToastKind = "success" | "error" | "info";

type ToastItem = {
  id: number;
  message: string;
  kind: ToastKind;
};

const TOAST_EVENT = "alphamind-toast";
let toastSeq = 0;

export function showToast(message: string, kind: ToastKind = "info") {
  window.dispatchEvent(
    new CustomEvent<ToastItem>(TOAST_EVENT, {
      detail: { id: ++toastSeq, message, kind }
    })
  );
}

export function ToastViewport() {
  const [items, setItems] = useState<ToastItem[]>([]);

  useEffect(() => {
    function handleToast(event: Event) {
      const next = (event as CustomEvent<ToastItem>).detail;
      if (!next?.message) return;
      setItems((prev) => [...prev.slice(-3), next]);
      window.setTimeout(() => {
        setItems((prev) => prev.filter((item) => item.id !== next.id));
      }, 4200);
    }

    window.addEventListener(TOAST_EVENT, handleToast);
    return () => window.removeEventListener(TOAST_EVENT, handleToast);
  }, []);

  if (items.length === 0) {
    return null;
  }

  return (
    <div className="toast-viewport" aria-live="polite" aria-atomic="false">
      {items.map((item) => (
        <div
          key={item.id}
          className={`toast-item ${item.kind}`}
          role={item.kind === "error" ? "alert" : "status"}
        >
          <span className="toast-icon" aria-hidden="true">
            {item.kind === "success" ? (
              <CheckCircle2 size={16} />
            ) : item.kind === "error" ? (
              <AlertCircle size={16} />
            ) : (
              <Info size={16} />
            )}
          </span>
          <p>{item.message}</p>
          <button
            type="button"
            className="toast-close"
            aria-label="关闭通知"
            onClick={() => setItems((prev) => prev.filter((x) => x.id !== item.id))}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
}

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import { createOrderUpload } from "~/utils/order-upload";
import { getUploadBatchState, isUploadInProgress, type UploadJob } from "~/utils/upload-manager";

type UploadOptions = { onComplete?: () => void; keepRecordingOnError?: boolean };

type UploadManagerValue = {
  jobs: UploadJob[];
  enqueueUploads: (orderCode: string, files: File[], options?: UploadOptions) => { batchId: string; jobIds: string[] };
};

const UploadManagerContext = createContext<UploadManagerValue | null>(null);

function createClientId(prefix: string) {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return `${prefix}-${crypto.randomUUID()}`;
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function RecordingRecovery({ recovery, onDiscard }: { recovery: NonNullable<UploadJob["recovery"]>; onDiscard: () => void }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const objectUrl = URL.createObjectURL(recovery.file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [recovery.file]);

  return <div className="mt-2">
    <p>Unduh salinan sebelum menutup atau memuat ulang tab.</p>
    <div className="mt-1 flex flex-wrap gap-3 underline">
      <button type="button" onClick={recovery.retry}>Coba lagi</button>
      {url && <a href={url} download={recovery.file.name}>Unduh rekaman</a>}
      <button type="button" onClick={onDiscard}>Buang rekaman</button>
    </div>
  </div>;
}

function UploadTray({ jobs, onDiscard }: { jobs: UploadJob[]; onDiscard: (id: string) => void }) {
  const pendingJobs = jobs.filter((job) => job.state !== "COMPLETED");
  const visibleJobs = pendingJobs.filter((job, index) => job.recovery || index >= pendingJobs.length - 5);
  if (!visibleJobs.length) return null;
  const activeCount = pendingJobs.filter((job) => isUploadInProgress([job])).length;

  return <aside className="fixed bottom-5 right-5 z-30 w-[min(22rem,calc(100vw-2.5rem))] rounded-2xl border border-[#e6ded2] bg-white p-4 shadow-xl" aria-live="polite" aria-label="Status upload global">
    <div className="flex items-center justify-between gap-3">
      <p className="text-sm font-semibold">{activeCount ? `Upload berjalan (${activeCount})` : "Upload perlu perhatian"}</p>
      <span className="text-xs text-[#968b7e]">tetap aktif saat pindah tab</span>
    </div>
    <div className="mt-3 max-h-[55vh] space-y-2 overflow-y-auto">
      {visibleJobs.map((job) => <div key={job.id} className="text-xs">
        <div className="flex justify-between gap-3"><span className="truncate">{job.recovery && `${job.orderCode} · `}{job.fileName}</span><span className={job.state === "ERROR" ? "text-red-700" : "text-[#84796c]"}>{job.state === "ERROR" ? "Gagal" : job.state === "FINALIZING" ? "Menyimpan ke order…" : `${job.progress}%`}</span></div>
        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[#eee7df]"><div className={`h-full rounded-full ${job.state === "ERROR" ? "bg-red-500" : "bg-[#25231f]"}`} style={{ width: `${job.state === "ERROR" ? 100 : job.progress}%` }} /></div>
        {job.error && <p className="mt-1 text-red-700">{job.error}</p>}
        {job.recovery && <RecordingRecovery recovery={job.recovery} onDiscard={() => onDiscard(job.id)} />}
      </div>)}
    </div>
  </aside>;
}

export function UploadManagerProvider({ children }: { children: ReactNode }) {
  const [jobs, setJobs] = useState<UploadJob[]>([]);

  const enqueueUploads = useCallback((orderCode: string, files: File[], options: UploadOptions = {}) => {
    const batchId = createClientId("batch");
    const newJobs = files.map((file) => ({ id: createClientId("upload"), batchId, orderCode, fileName: file.name, progress: 0, state: "QUEUED" as const }));
    setJobs((current) => [...current, ...newJobs]);
    let remaining = files.length;

    async function processFile(file: File, id: string) {
      const upload = createOrderUpload(orderCode, file);
      function update(state: UploadJob["state"], progress: number, error?: string, recovery?: UploadJob["recovery"]) {
        setJobs((current) => current.map((job) => job.id === id ? { ...job, state, progress, error, recovery } : job));
      }

      async function attempt() {
        try {
          await upload(update);
        } catch (error) {
          let retried = false;
          const retry = () => {
            if (retried) return;
            retried = true;
            void attempt();
          };
          const recovery = options.keepRecordingOnError ? { file, retry } : undefined;
          update("ERROR", 0, error instanceof Error ? error.message : "Upload gagal.", recovery);
          return;
        }
        update("COMPLETED", 100);
        remaining -= 1;
        if (remaining === 0) options.onComplete?.();
      }
      await attempt();
    }

    async function processBatch() {
      for (const [index, file] of files.entries()) await processFile(file, newJobs[index].id);
    }
    void processBatch();
    return { batchId, jobIds: newJobs.map((job) => job.id) };
  }, []);

  const value = useMemo(() => ({ jobs, enqueueUploads }), [enqueueUploads, jobs]);
  return <UploadManagerContext.Provider value={value}>{children}<UploadTray jobs={jobs} onDiscard={(id) => setJobs((current) => current.filter((job) => job.id !== id))} /></UploadManagerContext.Provider>;
}

export function useUploadManager() {
  const context = useContext(UploadManagerContext);
  if (!context) throw new Error("useUploadManager harus digunakan di dalam UploadManagerProvider.");
  return context;
}

export { getUploadBatchState, isUploadInProgress };

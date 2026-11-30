function putWithProgress(url: string, file: File, onProgress: (progress: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("PUT", url);
    request.setRequestHeader("Content-Type", file.type);
    request.upload.onprogress = (event) => { if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100)); };
    request.onload = () => request.status >= 200 && request.status < 300 ? resolve() : reject(new Error("Upload ke storage gagal."));
    request.onerror = () => reject(new Error("Upload ke storage gagal."));
    request.send(file);
  });
}

type UploadResponse = { error?: string; uploadUrl?: string; key?: string; file?: { id?: number } };

async function postUpload(url: string, data: object, fallback: string): Promise<UploadResponse> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (response.status === 401 || (response.redirected && new URL(response.url).pathname === "/login")) {
    throw new Error("Sesi berakhir. Login di tab baru lalu coba lagi.");
  }
  const result = await response.json().catch(() => null);
  if (!response.ok || !result || typeof result !== "object") {
    throw new Error(typeof result?.error === "string" ? result.error : fallback);
  }
  return result;
}

export function createOrderUpload(orderCode: string, file: File, put = putWithProgress) {
  const base = `/api/orders/${orderCode}`;
  const metadata = { originalName: file.name, contentType: file.type, sizeBytes: file.size };
  let uploadedKey: string;

  return async (report: (state: "UPLOADING" | "FINALIZING", progress: number) => void) => {
    if (!uploadedKey) {
      report("UPLOADING", 0);
      const presign = await postUpload(`${base}/presign`, metadata, "Gagal menyiapkan upload.");
      if (!presign.uploadUrl || !presign.key) throw new Error("Gagal menyiapkan upload.");
      await put(presign.uploadUrl, file, (progress) => report("UPLOADING", progress));
      uploadedKey = presign.key;
    }
    report("FINALIZING", 100);
    const complete = await postUpload(`${base}/files/complete`, { ...metadata, key: uploadedKey }, "Gagal mencatat file.");
    const fileId = complete.file?.id;
    if (typeof fileId !== "number" || !Number.isSafeInteger(fileId) || fileId <= 0) throw new Error("Gagal mencatat file.");
  };
}

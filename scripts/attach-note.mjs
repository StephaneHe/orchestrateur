// Text block that tells a turn about an attachment it gets by path (0.184.0).
// Videos cannot be sent as content blocks; documents (PDF, DOCX, TXT, MD, XLSX,
// CSV) are read with the Read tool — a PDF natively. Pure: path in, text out.
import path from 'node:path';

const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov', '.mkv']);

export function attachedFileNote(filePath) {
  const p = String(filePath);
  const ext = path.extname(p).toLowerCase();
  if (VIDEO_EXTS.has(ext)) {
    return `[Vidéo jointe — disponible sur le disque : ${p}]\nNote : l'API Claude ne prend pas en charge les vidéos en entrée. Tu ne peux pas visionner cette vidéo, mais tu peux en tenir compte dans ta réponse si le contexte le demande.`;
  }
  return `[Document joint (${ext.slice(1).toUpperCase() || 'fichier'}) — sur le disque : ${p}]\nLis-le avec l'outil Read (un PDF se lit directement ; un DOCX ou un XLSX est une archive : extrais-en le texte si besoin). Si ce document doit aller à un musicien, transmets-lui ce chemin.`;
}

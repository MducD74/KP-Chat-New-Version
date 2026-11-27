// Đọc form multipart (tải ảnh, tài liệu) vào bộ nhớ. Tên tệp tiếng Việt: đọc theo UTF-8. Vượt giới hạn: 413.
import type { NextFunction, Request, Response } from "express";
import multer from "multer";
import { HttpError } from "@kp/server-kit";

const parser = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 30 }, defParamCharset: "utf8" }).any();

export function upload(req: Request, res: Response, next: NextFunction) {
  if (!req.is("multipart/form-data")) return next();
  parser(req, res, (err?: unknown) => {
    if (!err) return next();
    const e = err as { code?: string; message?: string };
    if (e.code === "LIMIT_FILE_SIZE" || e.code === "LIMIT_FILE_COUNT") return next(new HttpError(413, e.code === "LIMIT_FILE_SIZE" ? "Tệp quá lớn" : "Quá nhiều tệp"));
    next(new HttpError(400, "Không đọc được tệp tải lên"));
  });
}

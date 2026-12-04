// ============================================================
// CẤU HÌNH — Sửa 2 giá trị này cho đúng với tài khoản của bạn
// ============================================================
const SECRET_KEY      = "Kntvntd482001!";          // Phải khớp với SECRET_KEY trong index.html
const DRIVE_FOLDER_ID = "1DHIBw5JG34-PaAb12AI_khZeZ50zqjsN";      // ID thư mục Drive để lưu video
const SPREADSHEET_ID  = "1uM5PemCsuBM2XNbRr9ME4aSC3nqwP5Fsutogsw6KcKI"; // ĐIỀN ID GOOGLE SHEET VÀO ĐÂY NẾU BẠN DÙNG SCRIPT ĐỘC LẬP (Lấy từ URL của file Sheet)
const SHEET_NAME      = "VideoLog"; // ĐIỀN TÊN TRANG TÍNH CHỨA VIDEO (Vd: "Trang tính 1" hoặc để trống để tự động lấy sheet đầu tiên)
//   Cách lấy: Mở thư mục Drive → URL trình duyệt sẽ có dạng
//   https://drive.google.com/drive/folders/1AbCdEfGhIj...
//   Lấy đoạn sau /folders/ là DRIVE_FOLDER_ID

// ============================================================
// ROUTER CHÍNH
// ============================================================
function doPost(e) {
  try {
    var req  = JSON.parse(e.postData.contents);
    var key  = req.key;
    var action = req.action;
    var data = req.data || {};

    if (key !== SECRET_KEY) {
      return json({ ok: false, error: "Sai SECRET_KEY." });
    }

    if (action === "getUploadUrl")     return handleGetUploadUrl(data);
    if (action === "uploadVideoChunk") return handleUploadChunk(data);
    if (action === "logVideo")         return handleLogVideo(data);
    if (action === "searchVideo")      return handleSearchVideo(data);
    if (action === "getRecentVideos")  return handleGetRecentVideos(data);
    if (action === "deleteVideo")      return handleDeleteVideo(data.trackingCode);

    return json({ ok: false, error: "Action không hợp lệ: " + action });
  } catch(err) {
    return json({ ok: false, error: "Lỗi hệ thống: " + err.toString() });
  }
}

function doGet(e) {
  return json({ ok: true, message: "VBC Apps Script đang hoạt động." });
}

// ============================================================
// 1. Mở phiên Resumable Upload — trả về uploadUrl cho Frontend
// ============================================================
function handleGetUploadUrl(data) {
  try {
    var fileName    = data.fileName    || ("video_" + Date.now() + ".webm");
    var mimeType    = data.mimeType    || "video/webm";

    var metadata = {
      name    : fileName,
      parents : [DRIVE_FOLDER_ID],
      mimeType: mimeType
    };

    var token = ScriptApp.getOAuthToken();
    var initRes = UrlFetchApp.fetch(
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable",
      {
        method      : "POST",
        headers     : {
          "Authorization" : "Bearer " + token,
          "Content-Type"  : "application/json; charset=UTF-8",
          "X-Upload-Content-Type"   : mimeType,
          "X-Upload-Content-Length" : data.fileSize || 0
        },
        payload     : JSON.stringify(metadata),
        muteHttpExceptions: true
      }
    );

    var uploadUrl = initRes.getHeaders()["Location"];
    if (!uploadUrl) {
      throw new Error("Drive không trả về Location header. Response: " + initRes.getContentText());
    }

    return json({ ok: true, uploadUrl: uploadUrl });
  } catch(err) {
    return json({ ok: false, error: err.toString() });
  }
}

// ============================================================
// 2. Trung chuyển (Proxy) từng chunk video lên Drive API
// ============================================================
function handleUploadChunk(data) {
  try {
    var uploadUrl = data.uploadUrl;
    var base64Data = data.base64;
    var startByte = data.startByte;
    var chunkSize = data.chunkSize;
    var totalSize = data.totalSize;

    // Decode base64 sang byte array
    var blob = Utilities.base64Decode(base64Data);

    var endByte = startByte + chunkSize - 1;
    var contentRange = "bytes " + startByte + "-" + endByte + "/" + totalSize;

    var res = UrlFetchApp.fetch(uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Range": contentRange
      },
      payload: blob,
      muteHttpExceptions: true
    });

    var statusCode = res.getResponseCode();
    if (statusCode === 308) {
      // Chunk thành công, Drive báo cần gửi tiếp
      return json({ ok: true, status: 308 });
    } else if (statusCode === 200 || statusCode === 201) {
      // Hoàn tất file
      var resJson = JSON.parse(res.getContentText());
      return json({ ok: true, status: statusCode, fileId: resJson.id });
    } else {
      throw new Error("Lỗi Drive API: " + statusCode + " - " + res.getContentText());
    }
  } catch (err) {
    return json({ ok: false, error: err.toString() });
  }
}

// ============================================================
// 3. Ghi log vào Sheet sau khi Frontend hoàn tất
// ============================================================
function handleLogVideo(data) {
  try {
    var sheet = getSheet();
    if (sheet.getLastRow() === 0) {
      sheet.appendRow(["fileName", "trackingCode", "uploadDate", "deleteDate", "fileId", "driveUrl"]);
    }
    
    var dateToStore = data.uploadDate || new Date().toISOString();
    var fileId = "";
    if (data.driveUrl) {
      var match = data.driveUrl.match(/\/d\/([a-zA-Z0-9_-]{20,})/);
      if (match && match[1]) fileId = match[1];
    }
    
    // Ghi đúng chuẩn cột: A=fileName, B=trackingCode, C=uploadDate, D=deleteDate, E=fileId, F=driveUrl
    sheet.appendRow([
      data.fileName     || "",
      data.trackingCode || "",
      dateToStore,
      "", // deleteDate (trống)
      fileId,
      data.driveUrl     || ""
    ]);
    return json({ ok: true, driveUrl: data.driveUrl });
  } catch(err) {
    return json({ ok: false, error: err.toString() });
  }
}

// Hàm đọc dữ liệu linh hoạt (tự sửa lỗi những dòng bị sai thứ tự cột)
function parseRow(row) {
  var fileName = row[0] || "";
  var trackingCode = row[1] || "";
  
  // Sửa lỗi dòng bị ngược (A=trackingCode, B=fileName) ở 3 video gần nhất
  if (String(fileName).indexOf('.webm') === -1 && String(fileName).indexOf('.mp4') === -1) {
    if (String(trackingCode).indexOf('.webm') > -1 || String(trackingCode).indexOf('.mp4') > -1) {
      var tmp = fileName; fileName = trackingCode; trackingCode = tmp;
    }
  }

  var driveUrl = row[5] || "";
  if (String(driveUrl).indexOf('drive.google.com') === -1) {
    // Nếu rỗng, dò tìm cột C hoặc các cột khác
    for (var c=2; c<row.length; c++) {
      if (row[c] && String(row[c]).indexOf('drive.google.com') > -1) { driveUrl = row[c]; break; }
    }
  }

  var uploadDate = serializeDate(row[2]);
  if (!uploadDate) {
    // Dò tìm ở cột D hoặc E (vì dữ liệu cũ bị shift cột)
    for (var c=3; c<row.length; c++) {
      var d2 = serializeDate(row[c]);
      if (d2 && String(row[c]).indexOf('drive.google.com') === -1) { uploadDate = d2; break; }
    }
  }
  
  return {
    trackingCode: String(trackingCode).trim(),
    fileName: String(fileName).trim(),
    driveUrl: String(driveUrl).trim(),
    uploadDate: uploadDate
  };
}

// ============================================================
// 4. Tìm kiếm video theo mã vận đơn
// ============================================================
function handleSearchVideo(data) {
  try {
    var sheet  = getSheet();
    var values = sheet.getDataRange().getValues();
    var code   = String(data.trackingCode || "").trim();

    for (var i = 1; i < values.length; i++) {
      var parsed = parseRow(values[i]);
      if (parsed.trackingCode === code) {
        // Kiểm tra xem file Drive còn tồn tại không
        var match = parsed.driveUrl.match(/\/d\/([a-zA-Z0-9_-]{20,})/);
        if (match && match[1]) {
          try {
            var file = DriveApp.getFileById(match[1]);
            if (file.isTrashed()) {
              sheet.deleteRow(i + 1);
              return json({ ok: false, error: "Video đã bị xóa trong Google Drive (Thùng rác)." });
            }
          } catch(e) {
            sheet.deleteRow(i + 1);
            return json({ ok: false, error: "Video không còn tồn tại trên Google Drive." });
          }
        }
        
        return json({
          ok           : true,
          trackingCode : parsed.trackingCode,
          fileName     : parsed.fileName,
          driveUrl     : parsed.driveUrl,
          uploadDate   : parsed.uploadDate
        });
      }
    }
    // Nếu không tìm thấy trong sheet, thử tìm trực tiếp trên Drive (trường hợp bị mất log)
    var files = DriveApp.getFolderById(DRIVE_FOLDER_ID).searchFiles("title contains '" + code + "' and trashed = false");
    if (files.hasNext()) {
      var file = files.next();
      var fileName = file.getName();
      var driveUrl = file.getUrl();
      var uploadDate = file.getDateCreated().toISOString();
      
      // Tự động phục hồi lại vào Sheet
      sheet.appendRow([fileName, code, uploadDate, "", file.getId(), driveUrl]);
      
      return json({
        ok           : true,
        trackingCode : code,
        fileName     : fileName,
        driveUrl     : driveUrl,
        uploadDate   : uploadDate
      });
    }

    return json({ ok: false, error: "Không tìm thấy mã vận đơn." });
  } catch(err) {
    return json({ ok: false, error: err.toString() });
  }
}

// ============================================================
// 5. Lấy danh sách video gần đây
// ============================================================
function handleGetRecentVideos(data) {
  try {
    var sheet  = getSheet();
    var values = sheet.getDataRange().getValues();
    var limit  = data.limit || 5;
    
    var recent = [];
    var checkedCount = 0;
    
    for (var i = values.length - 1; i >= 1; i--) {
      var parsed = parseRow(values[i]);
      if (parsed.trackingCode !== "") {
        checkedCount++;
        if (checkedCount > 15) break; // Tránh check quá nhiều file bị xóa gây chậm/timeout API
        
        var isValid = true;
        var match = parsed.driveUrl.match(/\/d\/([a-zA-Z0-9_-]{20,})/);
        if (match && match[1]) {
          try {
            var file = DriveApp.getFileById(match[1]);
            if (file.isTrashed()) isValid = false;
          } catch(e) {
            isValid = false; // File bị xóa vĩnh viễn hoặc mất quyền
          }
        }
        
        if (isValid) {
          recent.push(parsed);
          if (recent.length >= limit) break;
        } else {
          // Xóa luôn dòng này khỏi sheet vì video đã bị xóa trên Drive
          sheet.deleteRow(i + 1);
        }
      }
    }
    
    return json({ ok: true, videos: recent });
  } catch(err) {
    return json({ ok: false, error: err.toString() });
  }
}

// ============================================================
// 6. Xóa video (Drive + Sheet)
// ============================================================
function handleDeleteVideo(trackingCode) {
  try {
    var sheet  = getSheet();
    var values = sheet.getDataRange().getValues();
    var code   = String(trackingCode || "").trim();

    for (var i = 1; i < values.length; i++) {
      var parsed = parseRow(values[i]);
      if (parsed.trackingCode === code) {
        var driveUrl = parsed.driveUrl;
        var match = driveUrl.match(/\/d\/([a-zA-Z0-9_-]{20,})/);
        if (match && match[1]) {
          try {
            DriveApp.getFileById(match[1]).setTrashed(true);
          } catch(e) {
            console.warn("Không xóa được file Drive:", e);
          }
        }
        sheet.deleteRow(i + 1);
        return json({ ok: true });
      }
    }
    return json({ ok: false, error: "Không tìm thấy mã vận đơn để xóa." });
  } catch(err) {
    return json({ ok: false, error: err.toString() });
  }
}

// ============================================================
// 7. Xóa tự động video quá hạn (chạy qua Trigger hàng ngày)
// ============================================================
/**
 * autoDeleteOldVideos:
 *   Quét toàn bộ sheet, xóa mọi video có uploadDate quá AUTO_DELETE_DAYS ngày.
 *   Gọi hàm này từ Time-driven Trigger (hàng ngày) để video tự động dọn dẹp.
 *
 * Cách cài Trigger:
 *   1. Mở Apps Script → menu Chỉnh sửa (Edit) → Trình kích hoạt của dự án (Project triggers)
 *   2. Thêm trigger mới:
 *        Chọn hàm: autoDeleteOldVideos
 *        Nguồn sự kiện: Theo thời gian (Time-driven)
 *        Loại: Bộ hẹn giờ theo ngày (Day timer)
 *        Thời điểm: 0h – 1h (nửa đêm)
 *   3. Lưu lại.
 */
const AUTO_DELETE_DAYS = 20; // Số ngày giữ video trước khi tự xóa

function cleanupOldVideos() {
  try {
    var sheet  = getSheet();
    var values = sheet.getDataRange().getValues();
    var now    = new Date();
    var cutoff = new Date(now.getTime() - AUTO_DELETE_DAYS * 24 * 60 * 60 * 1000);

    var deletedCount = 0;
    // Duyệt từ dưới lên để việc xóa dòng không làm lệch chỉ số
    for (var i = values.length - 1; i >= 1; i--) {
      var parsed = parseRow(values[i]);
      if (!parsed.trackingCode) continue;

      var uploadDate = parsed.uploadDate ? new Date(parsed.uploadDate) : null;
      if (!uploadDate || isNaN(uploadDate.getTime())) continue;

      if (uploadDate < cutoff) {
        // Xóa file trên Drive
        var match = parsed.driveUrl ? parsed.driveUrl.match(/\/d\/([a-zA-Z0-9_-]{20,})/) : null;
        if (match && match[1]) {
          try {
            var file = DriveApp.getFileById(match[1]);
            if (!file.isTrashed()) {
              file.setTrashed(true);
              console.log("[AutoDelete] Đã xóa file Drive: " + parsed.fileName + " (" + parsed.trackingCode + ")");
            }
          } catch(e) {
            console.warn("[AutoDelete] Không xóa được file Drive (" + match[1] + "): " + e);
          }
        }
        // Xóa dòng trong sheet
        sheet.deleteRow(i + 1);
        deletedCount++;
      }
    }

    console.log("[AutoDelete] Hoàn tất. Đã xóa " + deletedCount + " video quá " + AUTO_DELETE_DAYS + " ngày (trước " + cutoff.toISOString() + ").");
    return deletedCount;
  } catch(err) {
    console.error("[AutoDelete] Lỗi: " + err.toString());
    throw err;
  }
}

/**
 * createDailyTrigger:
 *   Tạo Time-driven Trigger chạy autoDeleteOldVideos mỗi ngày lúc nửa đêm.
 *   Chỉ cần chạy hàm này 1 lần duy nhất từ Apps Script Editor.
 *   Sau đó Trigger sẽ tự động kích hoạt mỗi ngày mà không cần thao tác gì thêm.
 */
function createDailyTrigger() {
  // Xóa trigger cũ (nếu có) để tránh trùng lặp
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === "cleanupOldVideos") {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  // Tạo trigger mới: chạy mỗi ngày lúc 0h–1h (múi giờ của dự án)
  ScriptApp.newTrigger("cleanupOldVideos")
    .timeBased()
    .everyDays(1)
    .atHour(0)
    .create();
  console.log("[Trigger] Đã tạo trigger chạy autoDeleteOldVideos mỗi ngày lúc 0h.");
}

// ============================================================
// Helper
// ============================================================
function getSheet() { 
  var ss = null;
  if (SPREADSHEET_ID && SPREADSHEET_ID.trim() !== "") {
    ss = SpreadsheetApp.openById(SPREADSHEET_ID.trim());
  } else {
    ss = SpreadsheetApp.getActiveSpreadsheet();
  }
  
  if (!ss) {
    throw new Error("Không thể kết nối với Google Sheet. Vui lòng điền SPREADSHEET_ID ở đầu file Code.gs.");
  }
  
  if (SHEET_NAME && SHEET_NAME.trim() !== "") {
    var sheet = ss.getSheetByName(SHEET_NAME.trim());
    if (sheet) return sheet;
  }
  
  // Đọc sheet theo tên "Data" hoặc "Trang tính1", nếu không có thì lấy sheet đầu tiên
  return ss.getSheetByName("Data") || ss.getSheetByName("Trang tính1") || ss.getSheetByName("Sheet1") || ss.getSheetByName("Trang tính 1") || ss.getSheets()[0]; 
}
function json(obj) { return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON); }

/**
 * serializeDate: chuẩn hoá giá trị ngày giờ về ISO string.
 * Xử lý các trường hợp:
 *  - Date object (Google Sheets trả về khi cell là Date)
 *  - ISO string: "2026-07-11T01:30:47.000Z"
 *  - Locale VN string: "11/07/2026 1:30:47" (DD/MM/YYYY HH:MM:SS)  ← dữ liệu cũ bị lưu sai
 *  - Rỗng / null
 */
function serializeDate(val) {
  if (!val) return null;
  
  // Nếu là Date object (Sheets trả về kiểu này khi cell được nhận dạng là Date)
  if (val instanceof Date) {
    return isNaN(val.getTime()) ? null : val.toISOString();
  }
  
  var s = String(val).trim();
  if (s === "" || s === "undefined" || s === "null") return null;
  
  // Thử parse thẳng (ISO format hoặc en-US format)
  var d = new Date(s);
  if (!isNaN(d.getTime())) return d.toISOString();
  
  // Thử parse dạng DD/MM/YYYY HH:MM:SS (locale VN — dữ liệu cũ bị lưu sai)
  // Ví dụ: "11/07/2026 1:30:47" hoặc "11/07/2026, 1:30:47"
  var m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})[, ]+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (m) {
    var day   = parseInt(m[1], 10);
    var month = parseInt(m[2], 10) - 1; // JS month 0-indexed
    var year  = parseInt(m[3], 10);
    var hour  = parseInt(m[4], 10);
    var min   = parseInt(m[5], 10);
    var sec   = m[6] ? parseInt(m[6], 10) : 0;
    var parsed = new Date(year, month, day, hour, min, sec);
    if (!isNaN(parsed.getTime())) return parsed.toISOString();
  }
  
  // Thử parse dạng HH:mm:ss DD/MM/YYYY (do data.uploadDate cũ có lúc lưu kiểu này)
  var m2 = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?[, ]+(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m2) {
    var hour  = parseInt(m2[1], 10);
    var min   = parseInt(m2[2], 10);
    var sec   = m2[3] ? parseInt(m2[3], 10) : 0;
    var day   = parseInt(m2[4], 10);
    var month = parseInt(m2[5], 10) - 1;
    var year  = parseInt(m2[6], 10);
    var parsed = new Date(year, month, day, hour, min, sec);
    if (!isNaN(parsed.getTime())) return parsed.toISOString();
  }
  
  // Không parse được, trả về null để frontend hiển thị "Không rõ"
  return null;
}
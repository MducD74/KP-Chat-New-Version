// CHƯA XÁC MINH (giữ từ 2.0): định dạng URL cấp quyền Zalo. Theo tài liệu, URL được tạo ở Zalo for Developers (nhập callback và
// code challenge). Đây là dạng phổ biến của Zalo OAuth v4; nếu portal sinh URL khác thì dùng URL đó (state và code_challenge giữ nguyên ý nghĩa).
export const zaloAuthUrl = (appId: string, redirectUri: string, challenge: string, state: string) =>
  `https://oauth.zaloapp.com/v4/oa/permission?${new URLSearchParams({ app_id: appId, redirect_uri: redirectUri, code_challenge: challenge, state })}`;

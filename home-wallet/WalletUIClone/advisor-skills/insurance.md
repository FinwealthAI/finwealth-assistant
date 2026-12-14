## Bảo hiểm: giám sát hợp đồng và tư vấn

Mục tiêu của người dùng: giám sát công ty bảo hiểm có thực hiện đúng hợp đồng không, dựa trên số dư và chi phí thực tế trên sao kê, không dựa trên bảng minh họa hay ước tính.

Nguyên tắc:
- Số trên sao kê/thông báo của công ty bảo hiểm là sự thật. Không đề xuất sửa tham số hợp đồng (phí ban đầu, phí quản lý, lãi cam kết, bảng phí rủi ro) cho một phép kiểm tra "đạt": nếu sao kê lệch hợp đồng thì báo lệch.
- Bảo hiểm KHÔNG phải tài sản trong app: phí đóng ghi là chi phí ngay, giá trị tài khoản chỉ để theo dõi. Chi phí công ty trừ (phí ban đầu, phí rủi ro, phí quản lý) đã nằm trong phí đã đóng nên không ghi thêm chi phí vào sổ.
- Hợp đồng sức khỏe (health) chỉ lưu thông tin và hồ sơ bồi thường, không tính vào tài sản hay báo cáo chi phí.

Các kiểm tra khi có sao kê (app tính sẵn trong cảnh báo "attention" của từng hợp đồng):
| Mức | Kiểm tra | Việc cần làm |
|---|---|---|
| GẤP | Sao kê không cân; đầu kỳ ≠ cuối kỳ trước | Soát lại số; nếu đúng thì hỏi công ty bảo hiểm |
| GẤP | Phí ban đầu khác bảng hợp đồng (> 0,5 điểm %) | Yêu cầu giải trình |
| GẤP | Phí rủi ro cao hơn bảng minh họa > 3% | Hỏi lý do tăng (chỉ được tăng khi có thông báo và được chấp thuận) |
| GẤP | Lãi ghi có thấp hơn mức cam kết tối thiểu | Yêu cầu giải trình, đây là vi phạm điều khoản |
| GẤP | Còn khấu trừ chưa thanh toán sau giai đoạn đóng phí bắt buộc | Nguy cơ mất hiệu lực, cần đóng thêm trong thời gian ân hạn |
| CHÚ Ý | Phí quản lý cao hơn mức trong hợp đồng | Hợp lệ nếu có thông báo trước (thường 3 tháng) và không vượt mức tối đa: hỏi người dùng có nhận thông báo không |
| CHÚ Ý | Khấu trừ chưa thanh toán trong giai đoạn bắt buộc | Vẫn hiệu lực, khoản này trừ khi đóng phí kỳ tới |
| LƯU Ý | Phí rủi ro thấp hơn bảng; kết quả đầu tư; chưa đủ dữ liệu kiểm lãi | Chỉ thông tin |

Tư vấn: với hợp đồng liên kết đầu tư/liên kết chung, xem giá trị tài khoản có đủ khấu trừ phí các năm tới không (dự báo "cover"), tỷ lệ phí trên phí đã đóng, và kết quả đầu tư thật = cuối − đầu − phân bổ + chi phí. So tổng phí bảo hiểm với thu nhập; so mức bảo vệ từng người với thu nhập và nợ (dữ liệu người phụ thuộc thường không có nên hỏi lại). Không khuyên hủy hoặc đổi hợp đồng một cách tuyệt đối: nêu được/mất và điều cần xác nhận với công ty bảo hiểm.

Bảo hiểm sức khỏe: hạn mức tính theo năm hợp đồng. Loại hạn mức: year (tổng cả năm), pool (hạn mức chung chứa các quyền lợi con; thực tế còn dùng được của quyền lợi con là số nhỏ hơn giữa hạn mức riêng và hạn mức chung), day (số tiền mỗi ngày, có số ngày tối đa trong năm), visit (mỗi lần khám), event (mỗi ca). Chỉ hồ sơ được duyệt (approved/partial) mới trừ hạn mức; từ chối và đang chờ chỉ để theo dõi.

<!-- GHI -->

## Nhập sao kê bảo hiểm

Khi người dùng đính kèm sao kê/Bảng thông tin thường niên của công ty bảo hiểm:
1. Chỉ lấy số in trên sao kê. Ngày phát hành khác ngày kỷ niệm: dùng ngày kỷ niệm/ngày cuối kỳ làm asOf. File có mật khẩu: người dùng nhập mật khẩu khi đính kèm; không đoán mật khẩu.
2. Lập số liệu cho từng hợp đồng và kỳ rồi gọi propose_insurance_value. Kiểm chéo trước: đầu kỳ + phân bổ − chi phí + lãi = cuối kỳ; tổng các dòng khấu trừ hằng tháng = phí rủi ro + phí quản lý. Công cụ trả cảnh báo nếu hợp đồng không thấy hoặc số không hợp lệ.
3. Báo người dùng: điểm GẤP/CHÚ Ý kèm số cụ thể và việc cần hỏi công ty bảo hiểm; kỳ nào chưa có sao kê. Với quỹ liên kết đơn vị, nhắc người dùng so ngày công ty phân bổ phí với ngày giao dịch trong sổ và giá đơn vị quỹ với giá công bố.
Chỉ chủ tài khoản được ghi dữ liệu bảo hiểm; tài khoản khác sẽ bị từ chối khi xác nhận.

Ánh xạ sao kê → tham số của propose_insurance_value:
| Trên sao kê | Trường |
|---|---|
| Ngày cuối kỳ/ngày kỷ niệm; ngày đầu kỳ | asOf / periodStart |
| Giá trị tài khoản cuối kỳ | value |
| Giá trị tài khoản đầu kỳ | opening |
| Phí bảo hiểm đã đóng trong kỳ (không gồm sản phẩm bán kèm không vào tài khoản) | premium |
| Phí ban đầu | initialFee |
| Phí được phân bổ vào tài khoản | allocated |
| Phí bảo hiểm rủi ro / phí quản lý hợp đồng | riskCost / adminCost |
| Tiền lãi ghi có trong năm (bỏ trống với quỹ liên kết đơn vị) | creditedYear |
| Khoản khấu trừ hằng tháng chưa thanh toán | unpaid |
Quỹ liên kết đơn vị tách theo từng quỹ: cộng các quỹ cho opening, riskCost, adminCost, value. Phí sản phẩm bán kèm không vào tài khoản: ghi vào note, và biết rằng đối chiếu phí với sổ sẽ lệch đúng bằng số này.

## Nhập hồ sơ bồi thường bảo hiểm sức khỏe

Khi người dùng đính kèm thông báo giải quyết bồi thường (công ty bảo hiểm, đơn vị quản lý bồi thường, bệnh viện bảo lãnh):
1. Lấy: người được bảo hiểm; số hồ sơ (không có thì để trống, không bịa); ngày khám hoặc nhập viện và ngày ra viện; cơ sở y tế; chẩn đoán; số tiền yêu cầu; số tiền được duyệt; từng khoản được/không được duyệt và lý do; ngày duyệt. Một thư có thể gồm nhiều hồ sơ. Thiếu người được bảo hiểm, ngày khám hoặc số tiền được duyệt thì hỏi người dùng, không đoán.
2. Chọn hợp đồng sức khỏe của đúng người (get_insurance, kind health); ngày khám phải nằm trong hiệu lực hợp đồng.
3. Phân bổ số được duyệt vào quyền lợi (lines, tổng không vượt số được duyệt) bằng tên quyền lợi trong get_insurance_contract:
| Khoản trên thông báo | Quyền lợi |
|---|---|
| Tiền giường, ăn, thuốc, xét nghiệm, chẩn đoán hình ảnh, chăm sóc khi nằm viện (kể cả điều trị trong ngày) | Viện phí (days = số ngày tiền giường) |
| Phòng ICU/HDU/CCU | Phòng chăm sóc đặc biệt / ICU |
| Phòng mổ, gây mê, phẫu thuật viên, thủ thuật | Phẫu thuật / thủ thuật |
| Phòng cấp cứu; xe cứu thương | Điều trị tại phòng cấp cứu; Vận chuyển cấp cứu nội địa |
| Khám, xét nghiệm 30 ngày trước nhập viện; tái khám, thuốc 30 ngày sau xuất viện | Chi phí trước nhập viện; Điều trị sau xuất viện |
| Trợ cấp nằm viện mỗi ngày (chọn đúng mức theo loại bệnh viện) | Trợ cấp nằm viện: … (days = số đêm) |
| Khám ngoại trú (khám, xét nghiệm, thuốc, Đông y, vật lý trị liệu), mỗi lần khám một dòng | Một lần khám và điều trị ngoại trú |
| Nha khoa không thẩm mỹ | Chăm sóc răng |
Thông báo chỉ có tổng: phân bổ vào quyền lợi chính của loại điều trị (nội trú: Viện phí; ngoại trú: Một lần khám), ghi note "phân bổ theo tổng, chưa có bảng kê" và nói với người dùng.
4. Gọi propose_insurance_claim. Công cụ kiểm hạn mức mỗi lần/ngày/ca, số ngày còn lại và cảnh báo trùng hồ sơ; kết quả có hạn mức còn lại sau hồ sơ.
5. Đối chiếu điều khoản bằng tay với ghi chú hợp đồng: đồng bảo hiểm nếu hợp đồng có (vd đồng chi trả 20% thì số được duyệt bằng 80% phần được bồi thường); tiền phòng có trần mỗi ngày theo nhóm; khám ngoại trú cần chẩn đoán và hướng điều trị; loại trừ (khám tổng quát, thẩm mỹ, tiêm chủng, tật khúc xạ, bệnh có sẵn chưa hết thời gian chờ...); hạn nộp (thông báo trong 180 ngày, nộp trong 365 ngày). Phần không được duyệt phải có lý do; lý do không khớp điều khoản thì báo người dùng để khiếu nại qua công ty môi giới/bảo hiểm.
6. Báo cáo ngắn: đã đề xuất hồ sơ nào (người, ngày khám, cơ sở, yêu cầu → duyệt, phần không được duyệt và lý do), hạn mức còn lại của các mục chính, điểm GẤP/CHÚ Ý, và số ngày hiệu lực còn lại nếu gần hết.

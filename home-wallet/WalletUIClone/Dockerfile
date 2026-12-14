FROM node:22-alpine
WORKDIR /app
# poppler-utils: pdftotext/pdftoppm để cố vấn đọc sao kê PDF (kể cả PDF có mật khẩu)
RUN apk add --no-cache poppler-utils
# Phụ thuộc duy nhất: SDK chính thức của Anthropic cho cố vấn tài chính (khóa phiên bản trong package-lock.json)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY index.html style.css script.js server.js health.js invest.js db.js topup.js bills.js provision.js insurance.js card.js auth.js mailer.js mailsink.js totp.js qrcode.js capital.js internal-loan.js contribution.js subaccount.js budget.js goals.js goal-import.js goal-breakdown-ui.js social.js upcoming.js advisor.js advisor-llm.js advisor-reader.js advisor-tools.js advisor-actions.js advisor-files.js advisor-selftest.js mcp-store.js mcp-protocol.js mcp-privacy.js mcp-tools.js mcp-oauth.js mcp-server.js shared-aliases.js mcp-admin.js mcp-stdio.js categories.js freedom.js gifts.js gift-book-ui.js goal-links.js local-config.js login.html health-config.json category-taxonomy.json category-rules.json ./
COPY manifest.webmanifest sw.js ./
COPY advisor-skills ./advisor-skills
COPY vendor ./vendor
COPY icons ./icons
RUN node --check server.js && node --check health.js && node --check invest.js && node --check db.js && node --check topup.js && node --check bills.js && node --check provision.js && node --check insurance.js && node --check card.js && node --check auth.js && node --check mailer.js && node --check mailsink.js && node --check totp.js && node --check qrcode.js && node --check capital.js && node --check internal-loan.js && node --check contribution.js && node --check subaccount.js && node --check budget.js && node --check goals.js && node --check goal-import.js && node --check goal-breakdown-ui.js && node --check social.js && node --check upcoming.js && node --check advisor.js && node --check advisor-llm.js && node --check advisor-reader.js && node --check advisor-tools.js && node --check advisor-actions.js && node --check advisor-files.js && node --check advisor-selftest.js && node --check mcp-store.js && node --check mcp-protocol.js && node --check mcp-privacy.js && node --check mcp-tools.js && node --check mcp-oauth.js && node --check mcp-server.js && node --check mcp-admin.js && node --check mcp-stdio.js && node --check categories.js && node --check freedom.js && node --check gifts.js && node --check gift-book-ui.js && node --check goal-links.js && node --check local-config.js && node --check script.js && node --check sw.js
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
CMD ["node", "server.js"]

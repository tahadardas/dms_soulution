const fs = require('fs');
const path = require('path');

const cleanJson = (filePath) => {
    try {
        const content = fs.readFileSync(filePath, 'utf8');
        const parsed = JSON.parse(content);
        const cleaned = JSON.stringify(parsed, null, 2);
        fs.writeFileSync(filePath, cleaned, 'utf8');
        console.log(`Cleaned ${filePath}`);
    } catch (err) {
        console.error(`Error cleaning ${filePath}:`, err);
    }
};

const baseDir = 'd:/dms-soulution/apps/web/src/i18n/locales';
cleanJson(path.join(baseDir, 'ar/common.json'));
cleanJson(path.join(baseDir, 'en/common.json'));

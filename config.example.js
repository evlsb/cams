const path = require('path')

// Это безопасный шаблон конфигурации для репозитория.
// В нём нет рабочих логинов, паролей и реальных локальных настроек.
// Если проект нужно развернуть на другой машине, обычно достаточно:
// 1) скопировать этот файл в config.js
// 2) подставить свои данные
// 3) при необходимости скорректировать список камер и пороги сравнения
module.exports = {
  // Идентификатор договора или логин для формы входа.
  contractId: 'YOUR_CONTRACT_ID',

  // Пароль для авторизации на сайте камер.
  password: 'YOUR_PASSWORD',

  // Список камер, которые нужно обрабатывать.
  // Для каждой камеры указывается имя папки для хранения кадров и ссылка на саму камеру.
  cameras: [
    {
      folderName: 'camera_1',
      cameraUrl: 'https://example.com/camera-1',
    },
    {
      folderName: 'camera_2',
      cameraUrl: 'https://example.com/camera-2',
    },
  ],

  // Корневая папка для итоговых скриншотов.
  screenshotsRootDir: path.join(__dirname, 'screenshots'),

  // Корневая папка для временных загрузок.
  downloadsRootDir: path.join(__dirname, 'downloads'),

  // Интервал между попытками сделать скриншот для каждой камеры.
  captureIntervalMs: 3000,

  // Размер уменьшенного образца для сравнения изображений.
  sampleWidth: 64,
  sampleHeight: 64,

  // Порог чувствительности сравнения.
  perPixelDeltaThreshold: 32,
  minChangedPixelRatio: 0.02,
  minAverageDelta: 10,

  // Ограничение числа итераций.
  // 0 означает бесконечную работу до Ctrl+C.
  maxIterations: 0,

  // Название кнопки скриншота на сайте.
  screenshotButtonTitle: 'Сделать скриншот',

  // Таймауты и интервалы ожидания.
  buttonReadyTimeoutMs: 20000,
  downloadAppearTimeoutMs: 20000,
  stableFileChecks: 3,
  stableFileCheckDelayMs: 250,
  downloadPollIntervalMs: 250,
}

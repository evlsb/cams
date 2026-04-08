const fs = require('fs')
const path = require('path')
const sharp = require('sharp')
const { Builder, Browser, By, until } = require('selenium-webdriver')
const firefox = require('selenium-webdriver/firefox')
const {
  buttonReadyTimeoutMs,
  cameras,
  captureIntervalMs,
  contractId,
  downloadAppearTimeoutMs,
  downloadPollIntervalMs,
  downloadsRootDir,
  maxIterations,
  minAverageDelta,
  minChangedPixelRatio,
  password,
  perPixelDeltaThreshold,
  sampleHeight,
  sampleWidth,
  screenshotButtonTitle,
  screenshotsRootDir,
  stableFileCheckDelayMs,
  stableFileChecks,
} = require('./config')

const screenshotButtonSelector = `[title="${screenshotButtonTitle}"]`

let keepRunning = true

// Аккуратное завершение для длительного процесса сбора кадров.
process.on('SIGINT', () => {
  if (!keepRunning) {
    return
  }

  keepRunning = false
  console.log('\nStopping capture loop...')
})

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true })
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function pad(value, size = 2) {
  return String(value).padStart(size, '0')
}

// Имя камеры используется как часть пути на диске.
// Здесь заранее проверяем, что пользователь задал именно имя одной папки,
// а не вложенный путь и не строку с запрещёнными для Windows символами.
function validateCameraFolderName(folderName) {
  if (!folderName || folderName.trim() === '') {
    throw new Error('В config.js поле cameras[].folderName должно быть непустой строкой.')
  }

  if (folderName !== path.basename(folderName) || /[<>:"/\\|?*]/.test(folderName)) {
    throw new Error('В config.js поле cameras[].folderName должно содержать только имя одной папки без символов \\ / : * ? " < > |.')
  }
}

// Проверяем, что список камер задан корректно.
// Это позволяет поймать ошибки конфигурации до запуска браузеров и длительного цикла работы.
function validateCameras(cameraList) {
  if (!Array.isArray(cameraList) || cameraList.length === 0) {
    throw new Error('В config.js поле cameras должно содержать хотя бы одну камеру.')
  }

  const usedFolderNames = new Set()

  for (const camera of cameraList) {
    if (!camera || typeof camera !== 'object') {
      throw new Error('Каждый элемент массива cameras в config.js должен быть объектом.')
    }

    validateCameraFolderName(camera.folderName)

    if (!camera.cameraUrl || typeof camera.cameraUrl !== 'string') {
      throw new Error(`Для камеры "${camera.folderName}" в config.js нужно указать поле cameraUrl.`)
    }

    if (usedFolderNames.has(camera.folderName)) {
      throw new Error(`Имена папок камер должны быть уникальными. Повторяется: "${camera.folderName}".`)
    }

    usedFolderNames.add(camera.folderName)
  }
}

// Собираем все вычисляемые пути и удобные поля для одной камеры в единый объект.
// Так остальные функции получают готовый контекст и не зависят от глобальных переменных.
function createCameraContext(camera) {
  return {
    cameraUrl: camera.cameraUrl,
    folderName: camera.folderName,
    datasetRootDir: path.join(screenshotsRootDir, camera.folderName),
    downloadDir: path.join(downloadsRootDir, camera.folderName),
  }
}

function formatCameraPrefix(folderName) {
  return `[${folderName}]`
}

// Имя папки для конкретного дня.
// Каждый новый день автоматически получает свою собственную директорию.
function formatDateFolder(date) {
  const year = date.getFullYear()
  const month = pad(date.getMonth() + 1)
  const day = pad(date.getDate())

  return `${year}-${month}-${day}`
}

// Имена файлов содержат только дату и время.
// Миллисекунды добавлены, чтобы имена оставались уникальными без лишнего текста.
function formatTimestamp(date) {
  const year = date.getFullYear()
  const month = pad(date.getMonth() + 1)
  const day = pad(date.getDate())
  const hours = pad(date.getHours())
  const minutes = pad(date.getMinutes())
  const seconds = pad(date.getSeconds())
  const milliseconds = pad(date.getMilliseconds(), 3)

  return `${year}-${month}-${day}_${hours}-${minutes}-${seconds}-${milliseconds}`
}

// Возвращаем папку, в которую нужно сохранять кадры для конкретной даты.
// Структура получается такой: screenshots/<камера>/<YYYY-MM-DD>.
function getDatasetDirForDate(date, cameraDatasetRootDir) {
  return path.join(cameraDatasetRootDir, formatDateFolder(date))
}

// Формируем итоговый путь для сохранённого изображения.
// Кадр попадает в папку камеры, а внутри неё в подпапку за конкретный день.
// Если файл с таким временем уже существует, сдвигаемся вперёд на 1 мс, пока имя не станет свободным.
function buildDatasetFilePath(date, cameraDatasetRootDir) {
  const candidateDate = new Date(date.getTime())

  while (true) {
    const datasetDir = getDatasetDirForDate(candidateDate, cameraDatasetRootDir)
    ensureDir(datasetDir)

    const filePath = path.join(datasetDir, `${formatTimestamp(candidateDate)}.jpg`)
    if (!fs.existsSync(filePath)) {
      return filePath
    }

    candidateDate.setMilliseconds(candidateDate.getMilliseconds() + 1)
  }
}

// Папка загрузок используется только как временный буфер.
// Старые файлы от предыдущих запусков удаляются, чтобы проще было определить новое скачивание.
function clearDirectory(dirPath) {
  if (!fs.existsSync(dirPath)) {
    return
  }

  for (const entryName of fs.readdirSync(dirPath)) {
    const entryPath = path.join(dirPath, entryName)
    const entryStats = fs.statSync(entryPath)

    if (entryStats.isDirectory()) {
      fs.rmSync(entryPath, { recursive: true, force: true })
    } else {
      fs.unlinkSync(entryPath)
    }
  }
}

function listCompletedDownloads(dirPath) {
  return fs
    .readdirSync(dirPath)
    .filter((fileName) => !fileName.endsWith('.part'))
    .sort()
}

// Ждём, пока Firefox полностью закончит записывать скачанный файл.
// Считаем файл готовым только если его размер какое-то время остаётся неизменным.
async function waitForStableFile(filePath, checks = stableFileChecks, delayMs = stableFileCheckDelayMs) {
  let previousSize = -1
  let stableChecks = 0

  while (stableChecks < checks) {
    const stats = fs.statSync(filePath)

    if (stats.size === previousSize) {
      stableChecks += 1
    } else {
      stableChecks = 0
      previousSize = stats.size
    }

    await sleep(delayMs)
  }
}

// Ждём, пока после нажатия кнопки в папке загрузок появится новый файл скриншота.
async function waitForNewDownloadedFile(dirPath, filesBeforeDownload, timeoutMs = downloadAppearTimeoutMs) {
  const startedAt = Date.now()

  while (Date.now() - startedAt < timeoutMs) {
    const filesNow = listCompletedDownloads(dirPath)
    const newFileName = filesNow.find((fileName) => !filesBeforeDownload.has(fileName))

    if (newFileName) {
      const filePath = path.join(dirPath, newFileName)
      await waitForStableFile(filePath)
      return filePath
    }

    await sleep(downloadPollIntervalMs)
  }

  throw new Error('Screenshot file did not appear in the download directory.')
}

async function login(driver, cameraUrl) {
  await driver.get(cameraUrl)
  await driver.findElement(By.id('contractID')).sendKeys(contractId)
  await driver.findElement(By.id('password')).sendKeys(password)
  await driver.findElement(By.id('btnAuth')).click()
}

// Страница показывает кнопку раньше, чем плеер полностью готов.
// Поэтому ждём, пока кнопка появится, станет видимой, а её SVG-иконка перестанет быть помеченной как неактивная.
async function getReadyScreenshotButton(driver) {
  const screenshotButton = await driver.wait(
    until.elementLocated(By.css(screenshotButtonSelector)),
    buttonReadyTimeoutMs
  )

  await driver.wait(until.elementIsVisible(screenshotButton), buttonReadyTimeoutMs)
  await driver.wait(async () => {
    const iconClass = await screenshotButton.findElement(By.css('svg')).getAttribute('class')
    return !iconClass.includes('disabled')
  }, buttonReadyTimeoutMs)

  await driver.executeScript(
    'arguments[0].scrollIntoView({ block: "center", inline: "center" });',
    screenshotButton
  )

  return screenshotButton
}

// Запрашиваем один скриншот высокого качества через штатную кнопку сайта и возвращаем путь к скачанному файлу.
async function captureDownloadedScreenshot(driver, downloadDir) {
  const screenshotButton = await getReadyScreenshotButton(driver)
  const filesBeforeDownload = new Set(listCompletedDownloads(downloadDir))

  await screenshotButton.click()

  return waitForNewDownloadedFile(downloadDir, filesBeforeDownload)
}

// Преобразуем изображение в небольшой буфер оттенков серого.
// Это ускоряет сравнение, но при этом позволяет замечать движения и изменения освещения.
async function buildImageSample(filePath) {
  return sharp(filePath)
    .resize(sampleWidth, sampleHeight, { fit: 'fill' })
    .grayscale()
    .raw()
    .toBuffer()
}

// Сравниваем текущий скриншот с предыдущим сохранённым скриншотом.
// Намеренно сравниваем именно с предыдущим СОХРАНЁННЫМ кадром, а не просто с предыдущим проверенным.
// Так можно поймать постепенные изменения: несколько маленьких различий накапливаются, и в итоге новый кадр сохраняется.
function compareSamples(previousSample, currentSample) {
  if (!previousSample) {
    return {
      shouldSave: true,
      changedPixelRatio: 1,
      averageDelta: 255,
    }
  }

  if (previousSample.length !== currentSample.length) {
    return {
      shouldSave: true,
      changedPixelRatio: 1,
      averageDelta: 255,
    }
  }

  let changedPixels = 0
  let totalDelta = 0

  for (let index = 0; index < currentSample.length; index += 1) {
    const delta = Math.abs(currentSample[index] - previousSample[index])
    totalDelta += delta

    if (delta >= perPixelDeltaThreshold) {
      changedPixels += 1
    }
  }

  const changedPixelRatio = changedPixels / currentSample.length
  const averageDelta = totalDelta / currentSample.length
  const shouldSave =
    changedPixelRatio >= minChangedPixelRatio ||
    averageDelta >= minAverageDelta

  return {
    shouldSave,
    changedPixelRatio,
    averageDelta,
  }
}

function formatMetrics(metrics) {
  return `avg delta=${metrics.averageDelta.toFixed(2)}, changed=${(metrics.changedPixelRatio * 100).toFixed(2)}%`
}

// Сохраняем полезные кадры, перенося их из временной папки загрузок в папку датасета.
function saveDownloadedScreenshot(downloadedFilePath, capturedAt, cameraDatasetRootDir) {
  const targetPath = buildDatasetFilePath(capturedAt, cameraDatasetRootDir)
  fs.renameSync(downloadedFilePath, targetPath)
  return targetPath
}

// Удаляем текущую загрузку, если она слишком похожа на последний сохранённый кадр.
function discardDownloadedScreenshot(downloadedFilePath) {
  if (fs.existsSync(downloadedFilePath)) {
    fs.unlinkSync(downloadedFilePath)
  }
}

function createFirefoxOptions(downloadDir) {
  const options = new firefox.Options()

  // Принудительно сохраняем загрузки в нашу временную папку без показа диалога сохранения.
  options.setPreference('browser.download.folderList', 2)
  options.setPreference('browser.download.dir', downloadDir)
  options.setPreference('browser.download.useDownloadDir', true)
  options.setPreference('browser.download.manager.showWhenStarting', false)
  options.setPreference('browser.download.alwaysOpenPanel', false)
  options.setPreference('browser.helperApps.neverAsk.saveToDisk', 'image/jpeg,image/jpg,image/png,application/octet-stream')
  options.setPreference('pdfjs.disabled', true)

  return options
}

// Один независимый цикл сбора кадров для конкретной камеры.
// У каждой камеры свой браузер, свой downloadDir и своё состояние последнего сохранённого кадра.
async function runCameraCapture(cameraContext) {
  const { cameraUrl, datasetRootDir, downloadDir, folderName } = cameraContext
  const prefix = formatCameraPrefix(folderName)

  ensureDir(datasetRootDir)
  ensureDir(downloadDir)
  clearDirectory(downloadDir)

  const driver = await new Builder()
    .forBrowser(Browser.FIREFOX)
    .setFirefoxOptions(createFirefoxOptions(downloadDir))
    .build()

  try {
    await login(driver, cameraUrl)

    console.log(`${prefix} Папка камеры: ${datasetRootDir}`)
    console.log(`${prefix} Папка за сегодня: ${getDatasetDirForDate(new Date(), datasetRootDir)}`)
    console.log(`${prefix} Временная папка загрузок: ${downloadDir}`)
    console.log(`${prefix} Интервал съёмки: ${captureIntervalMs} мс`)

    let lastSavedSample = null
    let iteration = 0

    while (keepRunning) {
      const loopStartedAt = Date.now()
      const capturedAt = new Date()

      try {
        const downloadedFilePath = await captureDownloadedScreenshot(driver, downloadDir)
        const currentSample = await buildImageSample(downloadedFilePath)
        const metrics = compareSamples(lastSavedSample, currentSample)

        if (metrics.shouldSave) {
          const savedFilePath = saveDownloadedScreenshot(downloadedFilePath, capturedAt, datasetRootDir)
          lastSavedSample = currentSample
          console.log(`${prefix} [saved] ${path.basename(savedFilePath)} | ${formatMetrics(metrics)}`)
        } else {
          discardDownloadedScreenshot(downloadedFilePath)
          console.log(`${prefix} [skip]  ${formatTimestamp(capturedAt)} | ${formatMetrics(metrics)}`)
        }
      } catch (error) {
        console.error(`${prefix} [error] ${error.message}`)
      }

      iteration += 1

      if (maxIterations > 0 && iteration >= maxIterations) {
        break
      }

      if (!keepRunning) {
        break
      }

      const elapsedMs = Date.now() - loopStartedAt
      const waitMs = Math.max(0, captureIntervalMs - elapsedMs)
      await sleep(waitMs)
    }
  } catch (error) {
    console.error(`${prefix} [fatal] ${error.message}`)
  } finally {
    await driver.quit()
    console.log(`${prefix} Браузер закрыт.`)
  }
}

;(async function main() {
  validateCameras(cameras)

  const cameraContexts = cameras.map(createCameraContext)

  console.log(`Настроено камер: ${cameraContexts.length}`)
  for (const cameraContext of cameraContexts) {
    console.log(`- ${cameraContext.folderName}: ${cameraContext.cameraUrl}`)
  }

  await Promise.all(cameraContexts.map((cameraContext) => runCameraCapture(cameraContext)))
})().catch((error) => {
  console.error(error)
  process.exitCode = 1
})

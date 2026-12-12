function defineRoomClimate(cfg) {
  var target = cfg.name + "/Target temperature"
  var status = cfg.name + "/Status"
  var fan = cfg.breezer + "/Fan speed"
  var heater = cfg.breezer + "/Heater"
  var supplyTarget = cfg.breezer + "/Target temperature"
  var inletSensor = cfg.breezer + "/Inlet air temperature"
  var outletSensor = cfg.breezer + "/Outlet air temperature"
  var valveSwitch = cfg.valve + " Switch"
  var valveLevel = cfg.valve + " Dimming Level"
  var outputs = [
    { name: "Fan speed", title: "Скорость бризера", path: fan },
    { name: "Supply heater", title: "Нагрев приточного воздуха", path: heater },
    { name: "Supply target temperature", title: "Уставка температуры притока", path: supplyTarget, suffix: " °C" },
    { name: "Valve switch", title: "Выход клапана отопления", path: valveSwitch },
    { name: "Valve opening", title: "Заданное открытие клапана отопления", path: valveLevel, suffix: " %" }
  ]
  var unavailable = "Нет данных"

  var cells = {
    "Target temperature": {
      title: "Целевая температура комнаты", type: "range",
      units: "deg C", min: 16, max: 28, value: 22
    },
    "Status": {
      title: "Состояние", type: "text", readonly: true,
      value: "Ожидание данных", forceDefault: true
    }
  }
  var outputChanges = []
  outputs.forEach(function (output) {
    cells[output.name] = {
      title: output.title, type: "text", readonly: true,
      value: unavailable, forceDefault: true
    }
    outputChanges.push(output.path, output.path + "#error")
  })
  defineVirtualDevice(cfg.name, { title: cfg.title, cells: cells })

  var integral = 0
  var previousTime = null
  var lastSpeedChange = null
  var selectedSpeed = null
  var co2Steps = [700, 800, 900, 1000, 1200]

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value))
  }

  function measurement(path, min, max) {
    var raw = dev[path]
    if (dev[path + "#error"] ||
        !(typeof raw === "number" || (typeof raw === "string" && raw.trim() !== ""))) {
      return null
    }
    var value = Number(raw)
    return isFinite(value) && value >= min && value <= max ? value : null
  }

  function command(path, value) {
    var actual = dev[path]
    if (actual !== null && actual !== undefined && actual !== value) {
      dev[path] = value
    }
  }

  function refreshOutputs() {
    outputs.forEach(function (output) {
      var value = dev[output.path]
      var text = unavailable
      if (!dev[output.path + "#error"]) {
        if (typeof value === "boolean") {
          text = value ? "Вкл." : "Выкл."
        } else if ((typeof value === "number" && isFinite(value)) ||
                   (typeof value === "string" && value.trim() !== "")) {
          text = String(value) + (output.suffix || "")
        }
      }
      command(cfg.name + "/" + output.name, text)
    })
  }

  function ventilation(co2, outside, now) {
    var limit = outside === null || outside <= -10 ? 4 : (outside < 10 ? 5 : 6)
    var speed = selectedSpeed || 1
    if (co2 === null) {
      speed = 1
    } else {
      while (speed < limit && co2 >= co2Steps[speed - 1]) {
        speed++
      }
      while (speed > 1 && co2 < co2Steps[speed - 2] - 50) {
        speed--
      }
      if (lastSpeedChange !== null && now - lastSpeedChange < 120000) {
        speed = selectedSpeed
      }
    }
    speed = Math.min(speed, limit)
    if (speed !== selectedSpeed) {
      selectedSpeed = speed
      lastSpeedChange = now
    }
    command(fan, speed)
    return speed
  }

  function temperSupply(goal, room, outside, inlet, outlet) {
    var incoming = inlet === null ? outside : inlet
    if (goal === null || room === null || incoming === null || outlet === null) {
      command(heater, false)
      return
    }

    // Preserve the existing cold-weather limit on the breezer heater target.
    var coldWeather = (outside === null ? incoming : outside) <= -10
    var ceiling = coldWeather ? 10 : 17
    var desired = clamp(Math.round(goal - 3 + Math.min(0, goal - room)), 10, ceiling)
    command(supplyTarget, desired)
    if (incoming < desired - 1) {
      command(heater, true)
    } else if (incoming >= desired) {
      command(heater, false)
    }
  }

  function heating(goal, room, outside, outlet, speed, minutes) {
    if (goal === null || room === null) {
      integral = 0
      return 0
    }

    var error = goal - room
    // Starting gains in valve percentage points, degrees C and minutes.
    var demand = 18 * error
    if (outside !== null) {
      demand += 0.8 * Math.max(0, goal - outside)
    }
    if (outlet !== null) {
      demand += 0.25 * speed * (room - outlet)
    }
    var output = demand + integral
    if ((error > 0 && output < 100) || (error < 0 && output > 0)) {
      integral = clamp(integral + 0.3 * error * minutes, -100, 100)
    }
    return Math.round(clamp(demand + integral, 0, 100))
  }

  function update() {
    var now = Date.now()
    var minutes = previousTime === null ? 0 : clamp((now - previousTime) / 60000, 0, 1)
    previousTime = now
    var goal = measurement(target, 16, 28)
    var room = measurement(cfg.roomTemperature, -30, 60)
    var outside = measurement(cfg.outdoorTemperature, -70, 65)
    var inlet = measurement(inletSensor, -70, 65)
    var outlet = measurement(outletSensor, -70, 80)
    var co2 = measurement(cfg.co2, 1, 20000)
    var speed = ventilation(co2, outside, now)
    temperSupply(goal, room, outside, inlet, outlet)
    var opening = heating(goal, room, outside, outlet, speed, minutes)
    if (opening > 0) {
      command(valveSwitch, true)
    }
    command(valveLevel, opening)
    if (opening === 0) {
      command(valveSwitch, false)
    }

    var missing = []
    if (goal === null) missing.push("уставка")
    if (room === null) missing.push("комнатная температура")
    if (outside === null) missing.push("уличная температура")
    if (inlet === null) missing.push("температура на входе")
    if (outlet === null) missing.push("температура на выходе")
    if (co2 === null) missing.push("CO₂")
    command(status, missing.length ? "Проверьте данные: " + missing.join(", ") : "Авто")
    refreshOutputs()
  }

  setInterval(update, 30000)
  defineRule({ whenChanged: target, then: update })
  defineRule({ whenChanged: outputChanges, then: refreshOutputs })
}

global.__proto__.defineRoomClimate = defineRoomClimate

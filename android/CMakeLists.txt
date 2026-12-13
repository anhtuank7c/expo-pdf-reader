cmake_minimum_required(VERSION 3.22)
project(expopdfreader)

# PDFium from bblanchon/pdfium-binaries: shipped in the npm package, fetched by
# scripts/fetch-pdfium.mjs in a clone of the repository.
if(ANDROID_ABI STREQUAL "arm64-v8a")
  set(PDFIUM_ABI android-arm64)
elseif(ANDROID_ABI STREQUAL "x86_64")
  set(PDFIUM_ABI android-x64)
else()
  message(FATAL_ERROR "expo-pdf-reader: no PDFium build for ${ANDROID_ABI}. Build arm64-v8a and x86_64 only (reactNativeArchitectures=arm64-v8a,x86_64).")
endif()
set(PDFIUM_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../third-party/pdfium/${PDFIUM_ABI})
# Renamed from libpdfium.so by fetch-pdfium.mjs, so it cannot collide with
# another library's PDFium in the APK.
if(NOT EXISTS ${PDFIUM_DIR}/lib/libpdfepr.so)
  message(FATAL_ERROR "expo-pdf-reader: PDFium missing in ${PDFIUM_DIR}. In a clone of the repository, run `npm run fetch-pdfium`; the npm package includes it.")
endif()

add_library(pdfium SHARED IMPORTED)
set_target_properties(pdfium PROPERTIES IMPORTED_LOCATION ${PDFIUM_DIR}/lib/libpdfepr.so)

add_library(expopdfreader SHARED src/main/cpp/pdfreader.cpp)
target_include_directories(expopdfreader PRIVATE ${PDFIUM_DIR}/include)
target_link_libraries(expopdfreader pdfium jnigraphics log android)

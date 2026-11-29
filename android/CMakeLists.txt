cmake_minimum_required(VERSION 3.22)
project(expopdfreader)

# PDFium from bblanchon/pdfium-binaries, fetched by scripts/fetch-pdfium.mjs.
if(ANDROID_ABI STREQUAL "arm64-v8a")
  set(PDFIUM_ABI android-arm64)
elseif(ANDROID_ABI STREQUAL "x86_64")
  set(PDFIUM_ABI android-x64)
else()
  message(FATAL_ERROR "No PDFium build for ${ANDROID_ABI}")
endif()
set(PDFIUM_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../third-party/pdfium/${PDFIUM_ABI})
if(NOT EXISTS ${PDFIUM_DIR}/lib/libpdfium.so)
  message(FATAL_ERROR "PDFium missing: run `npm run fetch-pdfium` in the package root")
endif()

add_library(pdfium SHARED IMPORTED)
set_target_properties(pdfium PROPERTIES IMPORTED_LOCATION ${PDFIUM_DIR}/lib/libpdfium.so)

add_library(expopdfreader SHARED src/main/cpp/pdfreader.cpp)
target_include_directories(expopdfreader PRIVATE ${PDFIUM_DIR}/include)
target_link_libraries(expopdfreader pdfium jnigraphics log android)
